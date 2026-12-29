import { ACCOUNT_IDS, getAccountSummaries, getBotManager, type AccountId, type ActivityType } from "./bot-manager";
import { getMusicManager } from "./music-manager";
import { handleWelcomeMessage } from "./welcomer";
import { clearMentions, mentionChunks, recordMention } from "./mention-log";

const ANSI = String.fromCharCode(27) + "[";
const FENCE = String.fromCharCode(96).repeat(3);
const NL = String.fromCharCode(10);
const HELP_MESSAGE = [
  FENCE + "ansi",
  ANSI + "1;36m- xhelp [or xsetup]" + ANSI + "0m",
  ANSI + "1;32m- xstatus [online|idle|dnd|invisible|streaming]" + ANSI + "0m",
  ANSI + "1;33m- xactivity <type> <name> [artist] [album] [image-url] [twitch-id]" + ANSI + "0m",
  ANSI + "1;35m- xar join <channel-id> <account-count> (in this server)" + ANSI + "0m",
  ANSI + "1;35m- xjoin vc <guild-id> <channel-id> (all connected accounts)" + ANSI + "0m",
  ANSI + "1;31m- xplay <youtube-url> (all connected accounts)" + ANSI + "0m",
  ANSI + "1;32m- xpause (all connected accounts)" + ANSI + "0m",
  ANSI + "1;33m- xstop (all connected accounts)" + ANSI + "0m",
  ANSI + "1;35m- xwhitelist list|add <user-id> <label>|remove <entry-id>" + ANSI + "0m",
  ANSI + "1;31m- xnickname <guild-id> <nickname>" + ANSI + "0m",
  ANSI + "1;36m- xnick <nickname> (all connected accounts in this server)" + ANSI + "0m",
  ANSI + "1;36m- xlink <discord-invite-link>" + ANSI + "0m",
  ANSI + "1;33m- xcheck (messages mentioning you) | xcheck clear" + ANSI + "0m",
  ANSI + "1;36m- xautoreact|xar [all|count] @user @user2 <emoji> [super]" + ANSI + "0m",
  ANSI + "1;36m- xautoreact list | xautoreact off [@user]" + ANSI + "0m",
  ANSI + "1;32m- xaccounts" + ANSI + "0m",
  ANSI + "1;33m- xdisconnect" + ANSI + "0m",
  FENCE,
].join(NL);

export type AutoreactConfig = {
  id: string;
  targetUserId: string;
  targetLabel: string;
  emojiId: string;
  superReaction: boolean;
  accountCount: number | "all";
  accountIds: AccountId[];
  channelId: string;
};

type AutoreactStats = {
  matched: number;
  reacted: number;
  failed: number;
  lastError: string | null;
  lastMatchedAt: string | null;
  lastReactedAt: string | null;
};

let autoreactTargets: AutoreactConfig[] = [];
const autoreactTargetsByUser = new Map<string, AutoreactConfig[]>();
let autoreactTargetSeq = 0;
const attachedCommandClients = new WeakSet<object>();
const attachedAutomationClients = new WeakSet<object>();
const handledCommandMessages = new Set<string>();
const mirroredReactionKeys = new Set<string>();
const autoreactedMessageKeys = new Set<string>();
const pendingAutoreactKeys = new Set<string>();
const autoreactQueues = new Map<AccountId, Promise<void>>();
let autoreactStats: AutoreactStats = createAutoreactStats();
let autoreactRunId = 0;

const AUTOREACT_MAX_RETRIES = 2;
const AUTOREACT_TARGET_LIMIT = 100;
// Each account sends this many reactions at once. Higher finishes a burst of
// targets faster; Discord starts rate limiting above this.
const AUTOREACT_SLOTS_PER_ACCOUNT = 3;
// Messages the autoreact already handled. The primary-reaction mirror skips
// these so it can never add a plain reaction next to a super reaction.
const autoreactHandledMessageIds = new Set<string>();

function createAutoreactStats(): AutoreactStats {
  return {
    matched: 0,
    reacted: 0,
    failed: 0,
    lastError: null,
    lastMatchedAt: null,
    lastReactedAt: null,
  };
}

function send(message: any, content: string): Promise<unknown> {
  return message.channel.send(content);
}

function primaryManager() {
  return getBotManager("primary");
}

async function deleteControllerMessage(message: any): Promise<void> {
  // Fast path: delete through the client that received the command.
  try {
    if (typeof message?.delete === "function") {
      await message.delete();
      return;
    }
  } catch {
    // Fall through to the primary-client fetch below.
  }

  const primaryClient = primaryManager().getClient() as any;
  const channelId = message.channel?.id;
  const messageId = message.id;
  if (!primaryClient || !channelId || !messageId) return;

  try {
    const channel = await primaryClient.channels.fetch(channelId);
    const controllerMessage = await channel?.messages?.fetch(messageId);
    if (controllerMessage?.author?.id === primaryManager().getState().userId) {
      await controllerMessage.delete();
    }
  } catch {
    // The controller may not have permission to delete in this channel.
  }
}

async function replyAndDelete(message: any, content: string): Promise<void> {
  await send(message, content);
  await deleteControllerMessage(message);
}

function mentionedUser(message: any, args: string[]): { id: string; label: string } | null {
  const mentioned = message.mentions?.users?.first?.();
  if (mentioned?.id) {
    return { id: mentioned.id, label: mentioned.tag ?? mentioned.username ?? mentioned.id };
  }

  const rawMention = args.find((arg) => /^<@!?\d+>$/.test(arg)) ?? "";
  const match = rawMention.match(/^<@!?(\d+)>$/);
  if (match) return { id: match[1], label: rawMention };

  const rawUserId = args.find((arg) => /^\d{5,25}$/.test(arg));
  return rawUserId ? { id: rawUserId, label: rawUserId } : null;
}

function validEmojiId(value: string): boolean {
  const normalized = value.trim();
  if (/^\d{5,25}$/.test(normalized) || /^[\w~]+:\d{5,25}$/.test(normalized)) return true;

  // Discord also accepts regular Unicode emoji, including joined sequences
  // such as skin tones and keycaps. Reject whitespace so a sentence cannot be
  // accidentally treated as an emoji argument.
  return normalized.length > 0
    && normalized.length <= 32
    && !/\s/u.test(normalized)
    && !/^[\d#*]+$/u.test(normalized)
    && /\p{Emoji}/u.test(normalized);
}

function normalizeEmojiId(value: string): string {
  const customEmoji = value.match(/^<a?:([\w~]+):(\d+)>$/);
  return customEmoji ? customEmoji[1] + ":" + customEmoji[2] : value;
}

function boundedSetAdd(set: Set<string>, value: string, maxSize: number): void {
  set.add(value);
  if (set.size <= maxSize) return;
  const oldest = set.values().next().value;
  if (oldest) set.delete(oldest);
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function retryableReactionError(error: unknown): boolean {
  if (!error || typeof error !== "object") return true;
  const candidate = error as { status?: unknown; statusCode?: unknown; code?: unknown };
  const status = Number(candidate.status ?? candidate.statusCode);
  const code = Number(candidate.code);
  if (!Number.isFinite(status) && !Number.isFinite(code)) return true;
  return status === 429
    || status >= 500
    || code === 429;
}

function reactionErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 160);
  if (typeof error === "string") return error.slice(0, 160);
  return "Discord rejected the reaction";
}

const nitroCache = new Map<string, { value: boolean; at: number }>();
async function accountHasNitro(accountId: string, client: any): Promise<boolean> {
  const cached = nitroCache.get(accountId);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.value;
  try {
    const res = await fetch("https://discord.com/api/v10/users/@me", {
      headers: { Authorization: client.token },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return false;
    const me = (await res.json()) as { premium_type?: number };
    const value = Number(me.premium_type ?? 0) > 0;
    nitroCache.set(accountId, { value, at: Date.now() });
    return value;
  } catch {
    // A transient lookup failure must not cache "no Nitro" for later messages.
    return false;
  }
}

async function reactWithRetry(
  accountId: AccountId,
  channelId: string,
  messageId: string,
  emojiId: string,
  superReaction: boolean,
  key: string,
): Promise<void> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= AUTOREACT_MAX_RETRIES; attempt += 1) {
    try {
      const client = getBotManager(accountId).getClient() as any;
      if (!client?.token) throw new Error("Account is not connected");
      if (superReaction) {
        // Super reactions are Nitro-only. Accounts without Nitro skip entirely
        // instead of falling back to a normal reaction (that created a second,
        // duplicate reaction bubble next to the super one).
        if (!(await accountHasNitro(accountId, client))) {
          autoreactStats.lastError = accountLabel(accountId) + ": skipped (no Nitro, super reactions need Nitro)";
          return;
        }
        const token = client.token;
        if (!token) return;
        const encoded = encodeURIComponent(emojiId.replace(/^<a?:/, "").replace(/>$/, ""));
        const res = await fetch(
          "https://discord.com/api/v9/channels/" + channelId + "/messages/" + messageId
            + "/reactions/" + encoded + "/@me?location=Message&type=1",
          { method: "PUT", headers: { Authorization: token, "Content-Type": "application/json" } },
        );
        if (!res.ok) {
          // Never fall back to a normal reaction, but do retry and report.
          const error = new Error("Discord super reaction failed (" + res.status + ")") as Error & { status?: number; retryAfter?: number };
          error.status = res.status;
          if (res.status === 429) {
            const body = await res.json().catch(() => null) as { retry_after?: number } | null;
            error.retryAfter = body?.retry_after ? body.retry_after * 1000 : undefined;
          }
          throw error;
        }
      } else {
        // Use Discord's reaction endpoint directly. This avoids a channel lookup
        // and lets every connected account send its reaction at the same time.
        const encoded = encodeURIComponent(emojiId.replace(/^<a?:/, "").replace(/>$/, ""));
        const res = await fetch(
          "https://discord.com/api/v9/channels/" + channelId + "/messages/" + messageId
            + "/reactions/" + encoded + "/@me?location=Message",
          { method: "PUT", headers: { Authorization: client.token } },
        );
        if (!res.ok) {
          const error = new Error("Discord reaction failed (" + res.status + ")") as Error & { status?: number; retryAfter?: number };
          error.status = res.status;
          if (res.status === 429) {
            const body = await res.json().catch(() => null) as { retry_after?: number } | null;
            error.retryAfter = body?.retry_after ? body.retry_after * 1000 : undefined;
          }
          throw error;
        }
      }
      boundedSetAdd(autoreactedMessageKeys, key, 5000);
      autoreactStats.reacted += 1;
      autoreactStats.lastReactedAt = new Date().toISOString();
      autoreactAccountResults.set(accountId, { ok: true, at: new Date().toISOString(), error: null });
      return;
    } catch (error: unknown) {
      lastError = error;
      if (attempt >= AUTOREACT_MAX_RETRIES || !retryableReactionError(error)) break;

      const retryAfter = typeof error === "object" && error !== null
        ? Number((error as { retryAfter?: unknown }).retryAfter)
        : NaN;
      const delay = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter, 10000)
        : 500 * (attempt + 1);
      await sleep(delay);
    }
  }

  autoreactStats.failed += 1;
  autoreactStats.lastError = accountLabel(accountId) + ": " + reactionErrorMessage(lastError);
  autoreactAccountResults.set(accountId, { ok: false, at: new Date().toISOString(), error: reactionErrorMessage(lastError) });
  console.warn("[autoreact] " + autoreactStats.lastError);
}

const autoreactAccountResults = new Map<string, { ok: boolean; at: string; error: string | null }>();

function queueAutoreact(
  accountId: AccountId,
  channelId: string,
  messageId: string,
  authorId: string,
  emojiId: string,
  superReaction: boolean,
  key: string,
  runId: number,
  configSuperReaction: boolean,
): void {
  // Spread each account's work over a few lanes so one slow reaction does not
  // hold up the rest. Order inside a lane is preserved.
  let hash = 0;
  for (let i = 0; i < messageId.length; i += 1) hash = (hash * 31 + messageId.charCodeAt(i)) % 100000;
  const lane = (accountId + ":" + (hash % AUTOREACT_SLOTS_PER_ACCOUNT)) as AccountId;
  const previous = autoreactQueues.get(lane) ?? Promise.resolve();
  let next: Promise<void>;
  next = previous
    .catch(() => undefined)
    .then(async () => {
      if (runId !== autoreactRunId) return;
      const stillActive = (autoreactTargetsByUser.get(authorId) ?? []).some(
        (t) => resolveAccountIds(t).includes(accountId)
          && t.emojiId === emojiId
          && t.superReaction === configSuperReaction,
      );
      if (!stillActive) return;
      await reactWithRetry(accountId, channelId, messageId, emojiId, superReaction, key);
    })
    .finally(() => {
      pendingAutoreactKeys.delete(key);
      if (autoreactQueues.get(lane) === next) autoreactQueues.delete(lane);
    });
  autoreactQueues.set(lane, next);
}

async function handleAutoreactMessage(_observerAccountId: AccountId, message: any): Promise<void> {
  if (!autoreactTargets.length) return;
  const messageId = typeof message.id === "string" ? message.id : null;
  const channelId = typeof message.channel?.id === "string" ? message.channel.id : null;
  const authorId = message.author?.id;
  if (!messageId || !channelId || !authorId) return;
  const runId = autoreactRunId;

  // Indexed lookup keeps message handling constant-time even with 100 targets.
  const matchingTargets = autoreactTargetsByUser.get(authorId) ?? [];
  for (const config of matchingTargets) {
    if (config.channelId && message.channel?.id !== config.channelId) continue;

    // Only the first account that sees the message fans the reaction out, so
    // the work is not duplicated when several clients receive the same event.
    const dispatchKey = runId + ":dispatch:" + messageId + ":" + config.emojiId + ":" + Number(config.superReaction);
    if (autoreactedMessageKeys.has(dispatchKey) || pendingAutoreactKeys.has(dispatchKey)) continue;
    boundedSetAdd(autoreactedMessageKeys, dispatchKey, 5000);

    const accountIds = resolveAccountIds(config);
    if (!accountIds.length) continue;
    boundedSetAdd(autoreactHandledMessageIds, messageId, 5000);
    autoreactStats.matched += 1;
    autoreactStats.lastMatchedAt = new Date().toISOString();

    // Every account fires at the same time. In super mode the accounts without
    // Nitro drop out inside reactWithRetry, so no plain reaction is ever sent.
    for (const accountId of accountIds) {
      const key = runId + ":" + accountId + ":" + messageId + ":" + config.emojiId + ":" + Number(config.superReaction);
      if (autoreactedMessageKeys.has(key) || pendingAutoreactKeys.has(key)) continue;
      pendingAutoreactKeys.add(key);
      queueAutoreact(
        accountId,
        channelId,
        messageId,
        authorId,
        config.emojiId,
        config.superReaction,
        key,
        runId,
        config.superReaction,
      );
    }
  }
}

function extractInviteCode(value: string): string | null {
  let normalized = value.trim();
  for (const prefix of ["https://", "http://"]) {
    if (normalized.toLowerCase().startsWith(prefix)) normalized = normalized.slice(prefix.length);
  }
  if (normalized.toLowerCase().startsWith("www.")) normalized = normalized.slice(4);
  const segments = normalized.split("/").filter(Boolean);
  const host = segments[0]?.toLowerCase();
  if (host === "discord.gg" && segments[1]) return segments[1].split("?")[0];
  if ((host === "discord.com" || host === "discordapp.com") && segments[1]?.toLowerCase() === "invite" && segments[2]) return segments[2].split("?")[0];
  return null;
}

function accountLabel(accountId: AccountId): string {
  return "Account " + (ACCOUNT_IDS.indexOf(accountId) + 1);
}

export function connectedAccountIds(): AccountId[] {
  // Include accounts that are briefly reconnecting but still have a live
  // session token, so one flaky account doesn't silently drop out.
  return ACCOUNT_IDS.filter((accountId) => {
    const manager = getBotManager(accountId);
    if (manager.getState().connected) return true;
    const client = manager.getClient() as any;
    return Boolean(client?.token && client?.user?.id);
  });
}

// Accounts are resolved live, so an account that comes online after the
// command was issued still reacts.
export function resolveAccountIds(config: { accountCount: number | "all" }): AccountId[] {
  const connected = connectedAccountIds();
  if (config.accountCount === "all") return connected;
  return connected.slice(0, Math.max(0, Math.min(config.accountCount, connected.length)));
}

function rebuildAutoreactTargetIndex(): void {
  autoreactTargetsByUser.clear();
  for (const target of autoreactTargets) {
    const targets = autoreactTargetsByUser.get(target.targetUserId) ?? [];
    targets.push(target);
    autoreactTargetsByUser.set(target.targetUserId, targets);
  }
}

export function getAutoreactStatus() {
  const targets = autoreactTargets.map((t) => ({ ...t, accountIds: resolveAccountIds(t) }));
  const first = targets[0];
  return {
    active: targets.length > 0,
    targets,
    targetUserId: first?.targetUserId ?? null,
    targetLabel: first?.targetLabel ?? null,
    emojiId: first?.emojiId ?? null,
    channelId: first?.channelId ?? null,
    accountIds: first?.accountIds ?? ([] as AccountId[]),
    stats: { ...autoreactStats },
    accounts: ACCOUNT_IDS.map((accountId) => {
      const r = autoreactAccountResults.get(accountId);
      return {
        accountId,
        label: accountLabel(accountId),
        included: connectedAccountIds().includes(accountId),
        ok: r ? r.ok : null,
        error: r?.error ?? null,
        at: r?.at ?? null,
      };
    }),
  };
}

// Adds a target (or updates the existing one for the same user + channel).
// Channel may be blank = react in every channel.
export function startAutoreact(options: { targetUserId: string; targetLabel?: string; emojiId: string; channelId?: string; accountCount?: number | "all"; superReaction?: boolean }) {
  const targetUserId = options.targetUserId.trim();
  const channelId = (options.channelId ?? "").trim();
  const emojiId = normalizeEmojiId(options.emojiId.trim());
  const connected = connectedAccountIds();
  const accountCount: number | "all" = options.accountCount === undefined || options.accountCount === "all"
    ? "all"
    : Number(options.accountCount);
  const superReaction = options.superReaction === true;
  if (superReaction) {
    // Look up who has Nitro now, so the first message is not slowed down by it.
    for (const accountId of connectedAccountIds()) {
      const client = getBotManager(accountId).getClient() as any;
      if (client?.token) void accountHasNitro(accountId, client).catch(() => false);
    }
  }

  if (!/^\d{5,25}$/.test(targetUserId) || (channelId && !/^\d{5,25}$/.test(channelId)) || !validEmojiId(emojiId)) {
    throw new Error("Invalid user, channel, or emoji");
  }
  if (!connected.length) throw new Error("No connected accounts are available");
  if (accountCount !== "all" && (!Number.isInteger(accountCount) || accountCount < 1 || accountCount > ACCOUNT_IDS.length)) {
    throw new Error("Invalid account count");
  }

  const targetLabel = options.targetLabel?.trim() || targetUserId;
  const existing = autoreactTargets.find((t) => t.targetUserId === targetUserId && t.channelId === channelId);
  if (existing) {
    Object.assign(existing, { emojiId, accountCount, targetLabel, superReaction });
    existing.accountIds = resolveAccountIds(existing);
  } else {
    if (autoreactTargets.length >= AUTOREACT_TARGET_LIMIT) throw new Error("Autoreact supports up to 100 people");
    autoreactTargetSeq += 1;
    const config: AutoreactConfig = {
      id: String(Date.now()) + "-" + autoreactTargetSeq,
      targetUserId,
      targetLabel,
      emojiId,
      superReaction,
      accountCount,
      accountIds: [],
      channelId,
    };
    config.accountIds = resolveAccountIds(config);
    autoreactTargets.push(config);
  }
  rebuildAutoreactTargetIndex();
  return getAutoreactStatus();
}

// No id = stop everything. With id (or user id) = remove just that target.
export function stopAutoreact(idOrUserId?: string): void {
  if (!idOrUserId) {
    autoreactTargets = [];
    autoreactTargetsByUser.clear();
    autoreactRunId += 1;
    autoreactStats = createAutoreactStats();
    autoreactAccountResults.clear();
    autoreactedMessageKeys.clear();
    pendingAutoreactKeys.clear();
    return;
  }
  autoreactTargets = autoreactTargets.filter((t) => t.id !== idOrUserId && t.targetUserId !== idOrUserId);
  rebuildAutoreactTargetIndex();
}

async function handleCommand(message: any): Promise<void> {
  const primaryUserId = primaryManager().getState().userId;
  if (!primaryUserId || message.author?.id !== primaryUserId) return;
  const content = typeof message.content === "string" ? message.content.trim() : "";
  if (!content.toLowerCase().startsWith("x")) return;
  const messageId = typeof message.id === "string" ? message.id : null;
  if (messageId) {
    if (handledCommandMessages.has(messageId)) return;
    handledCommandMessages.add(messageId);
    if (handledCommandMessages.size > 2000) {
      const oldest = handledCommandMessages.values().next().value;
      if (oldest) handledCommandMessages.delete(oldest);
    }
  }

  const parts = content.slice(1).trim().split(/\s+/).filter(Boolean);
  const command = (parts.shift() ?? "").toLowerCase();
  const args = parts;
  const manager = primaryManager();

  if (command === "help" || command === "setup") {
    await replyAndDelete(message, HELP_MESSAGE);
    return;
  }
  if (command === "check") {
    await deleteControllerMessage(message);
    if (args[0]?.toLowerCase() === "clear") {
      clearMentions();
      return;
    }
    for (const chunk of mentionChunks()) await send(message, chunk);
    return;
  }
  if (command === "accounts") {
    const lines = getAccountSummaries().map((account) => account.label + ": " + (account.state.connected ? "connected" : "disconnected") + (account.state.username ? " (" + account.state.username + ")" : ""));
    await replyAndDelete(message, lines.join(NL));
    return;
  }
  if (command === "status") {
    const requested = args[0]?.toLowerCase();
    if (!requested) {
      const lines = connectedAccountIds().map((accountId) => {
        const state = getBotManager(accountId).getState();
        return accountLabel(accountId) + ": " + state.status + NL + "Activity: " + state.activityType;
      });
      await replyAndDelete(message, lines.length ? lines.join(NL) : "No connected accounts are available");
      return;
    }
    if (!["online", "idle", "dnd", "invisible", "streaming"].includes(requested)) {
      await replyAndDelete(message, "Usage: xstatus online|idle|dnd|invisible|streaming");
      return;
    }
    const updated: string[] = [];
    const failed: string[] = [];
    for (const accountId of connectedAccountIds()) {
      try {
        const state = await getBotManager(accountId).setStatus(
          requested as "online" | "idle" | "dnd" | "invisible" | "streaming",
          null,
          requested === "streaming" ? args[1] ?? "Twitch" : undefined,
          requested === "streaming" ? args[2] ?? null : undefined,
        );
        updated.push(accountLabel(accountId) + " (" + state.status + ")");
      } catch (error: unknown) {
        failed.push(accountLabel(accountId) + " (" + (error instanceof Error ? error.message : "failed") + ")");
      }
    }
    await replyAndDelete(message, "Status updated: " + (updated.length ? updated.join(", ") : "none") + (failed.length ? NL + "Failed: " + failed.join(", ") : ""));
    return;
  }
  if (command === "activity") {
    const type = args.shift()?.toLowerCase() as ActivityType | undefined;
    if (!type || !["none", "spotify", "playing", "watching", "competing"].includes(type)) {
      await replyAndDelete(message, "Usage: xactivity none|spotify|playing|watching|competing <name> [artist] [album] [image-url]");
      return;
    }
    const songTitle = args.shift() ?? null;
    const artist = args.shift() ?? null;
    const album = args.shift() ?? null;
    const imageUrl = args.shift() ?? null;
    const updated: string[] = [];
    const failed: string[] = [];
    for (const accountId of connectedAccountIds()) {
      try {
        const state = await getBotManager(accountId).setActivity(type, songTitle, artist, album, imageUrl);
        updated.push(accountLabel(accountId) + " (" + state.activityType + ")");
      } catch (error: unknown) {
        failed.push(accountLabel(accountId) + " (" + (error instanceof Error ? error.message : "failed") + ")");
      }
    }
    await replyAndDelete(message, "Activity updated: " + (updated.length ? updated.join(", ") : "none") + (failed.length ? NL + "Failed: " + failed.join(", ") : ""));
    return;
  }
  const isShortVoiceJoin = ["ar", "autoreact", "react"].includes(command) && args[0]?.toLowerCase() === "join";
  const isLegacyVoiceJoin = command === "join" && args[0]?.toLowerCase() === "vc";
  if (isShortVoiceJoin || isLegacyVoiceJoin) {
    // Remove the controller's own command before any slow Discord calls.
    await deleteControllerMessage(message);
    const guildId = isShortVoiceJoin
      ? message.guild?.id ?? message.guildId ?? message.channel?.guild?.id
      : args[1];
    const channelArg = isShortVoiceJoin ? args[1] : args[2];
    const channelId = channelArg?.match(/^<#(\d+)>$/)?.[1] ?? channelArg;
    const countArg = isShortVoiceJoin ? args[2] : undefined;
    const available = ACCOUNT_IDS.filter((accountId) => {
      const account = getBotManager(accountId);
      return account.getState().connected && Boolean(account.getClient());
    });
    if (isShortVoiceJoin && !guildId) {
      await send(message, "Use xar join inside the server containing the voice channel.");
      return;
    }
    if (!guildId || !channelId || !/^\d{5,25}$/.test(channelId)
      || (isShortVoiceJoin && (args.length !== 3 || !/^[1-9]\d*$/.test(countArg ?? "")))) {
      await send(message, isShortVoiceJoin
        ? "Usage: xar join <vc-id> <account-count>"
        : "Usage: xjoin vc <guild-id> <channel-id>");
      return;
    }
    const count = isShortVoiceJoin ? Number(countArg) : available.length;
    if (!available.length || !Number.isSafeInteger(count) || count > available.length) {
      await send(message, "Only " + available.length + " connected accounts are available; choose a count from 1 to " + available.length + ".");
      return;
    }
    const failed: string[] = [];
    for (const accountId of available.slice(0, count)) {
      const client = getBotManager(accountId).getClient();
      if (!client) {
        failed.push(accountLabel(accountId) + " (client unavailable)");
        continue;
      }
      try {
        await getMusicManager(accountId).join(client, guildId, channelId);
      } catch (error: unknown) {
        failed.push(accountLabel(accountId) + " (" + (error instanceof Error ? error.message : "join failed") + ")");
      }
    }
    // Successful joins are silent; only actionable failures are reported.
    if (failed.length) await send(message, "Failed: " + failed.join(", "));
    return;
  }
  if (command === "play") {
    const query = args.join(" ");
    if (!query) {
      await replyAndDelete(message, "Usage: xplay <youtube-url>");
      return;
    }
    const playing: string[] = [];
    const failed: string[] = [];
    for (const accountId of connectedAccountIds()) {
      try {
        const state = await getMusicManager(accountId).play(query);
        playing.push(accountLabel(accountId) + " (" + (state.currentTrackTitle ?? query) + ")");
      } catch (error: unknown) {
        failed.push(accountLabel(accountId) + " (" + (error instanceof Error ? error.message : "play failed") + ")");
      }
    }
    await replyAndDelete(message, "Playing: " + (playing.length ? playing.join(", ") : "none") + (failed.length ? NL + "Failed: " + failed.join(", ") : ""));
    return;
  }
  if (command === "pause") {
    const states = connectedAccountIds().map((accountId) => getMusicManager(accountId).pause());
    await replyAndDelete(message, states.some((state) => state.paused) ? "Playback paused for connected accounts" : "Playback resumed for connected accounts");
    return;
  }
  if (command === "stop") {
    connectedAccountIds().forEach((accountId) => getMusicManager(accountId).stop());
    await replyAndDelete(message, "Playback stopped for connected accounts");
    return;
  }
  if (command === "whitelist") {
    const action = args.shift()?.toLowerCase();
    if (action === "list") {
      const entries = manager.getWhitelist();
      await replyAndDelete(message, entries.length ? entries.map((entry) => entry.id + " " + entry.userId + " " + entry.label).join(NL) : "Whitelist is empty");
      return;
    }
    if (action === "add") {
      const userId = args.shift();
      const label = args.join(" ");
      if (!userId || !label) {
        await replyAndDelete(message, "Usage: xwhitelist add <user-id> <label>");
        return;
      }
      const entry = manager.addToWhitelist(userId, label);
      await replyAndDelete(message, "Whitelisted " + entry.label);
      return;
    }
    if (action === "remove") {
      const id = args.shift();
      if (!id || !manager.removeFromWhitelist(id)) {
        await replyAndDelete(message, "Whitelist entry not found");
        return;
      }
      await replyAndDelete(message, "Whitelist entry removed");
      return;
    }
    await replyAndDelete(message, "Usage: xwhitelist list|add <user-id> <label>|remove <entry-id>");
    return;
  }
  if (command === "nick") {
    const nickname = args.join(" ").trim();
    const guildId = message.guild?.id ?? message.channel?.guild?.id;
    if (!guildId || !nickname) {
      await replyAndDelete(message, "Usage: xnick <nickname> (in a server channel)");
      return;
    }
    if (nickname.length > 32) {
      await replyAndDelete(message, "Nickname must be 32 characters or fewer");
      return;
    }

    const connectedAccountIds = ACCOUNT_IDS.filter((accountId) => getBotManager(accountId).getState().connected);
    if (!connectedAccountIds.length) {
      await replyAndDelete(message, "No connected accounts are available");
      return;
    }

    const updated: AccountId[] = [];
    const skipped: AccountId[] = [];
    const failed: string[] = [];
    for (const accountId of connectedAccountIds) {
      const client = getBotManager(accountId).getClient() as any;
      const guild = client?.guilds?.cache?.get(guildId);
      if (!guild) {
        skipped.push(accountId);
        continue;
      }

      try {
        const member = guild.members.me;
        if (!member) throw new Error("member unavailable");
        await member.setNickname(nickname);
        updated.push(accountId);
      } catch (error: unknown) {
        const detail = error instanceof Error ? error.message : "nickname update failed";
        failed.push(accountLabel(accountId) + " (" + detail.slice(0, 120) + ")");
      }
    }

    const lines = [
      "xnick complete: " + nickname,
      "Updated: " + (updated.length ? updated.map(accountLabel).join(", ") : "none"),
      "Not in server: " + (skipped.length ? skipped.map(accountLabel).join(", ") : "none"),
      "Failed: " + (failed.length ? failed.join(", ") : "none"),
    ];
    await replyAndDelete(message, lines.join(NL));
    return;
  }
  if (command === "nickname") {
    const guildId = args.shift();
    const nickname = args.join(" ");
    const client = manager.getClient();
    const guild = guildId && client?.guilds.cache.get(guildId);
    if (!guild || !nickname) {
      await replyAndDelete(message, "Usage: xnickname <guild-id> <nickname>");
      return;
    }
    const member = guild.members.me;
    if (!member) throw new Error("Primary account is not in that guild");
    await member.setNickname(nickname);
    await replyAndDelete(message, "Primary nickname updated");
    return;
  }
  if (command === "link") {
    const inviteCode = extractInviteCode(args.join(" "));
    if (!inviteCode) {
      await replyAndDelete(message, "Usage: xlink <discord.gg or discord.com/invite link>");
      return;
    }

    const connectedAccountIds = ACCOUNT_IDS.filter((accountId) => getBotManager(accountId).getState().connected);
    if (!connectedAccountIds.length) {
      await replyAndDelete(message, "No connected accounts are available");
      return;
    }

    const joined: AccountId[] = [];
    const skipped: AccountId[] = [];
    const failed: string[] = [];
    for (const accountId of connectedAccountIds) {
      const client = getBotManager(accountId).getClient() as any;
      if (!client) {
        failed.push(accountLabel(accountId) + " (client unavailable)");
        continue;
      }

      try {
        const invite = await client.fetchInvite(inviteCode);
        const guildId = invite.guild?.id ?? invite.guild?.guildId;
        if (guildId && client.guilds.cache.has(guildId)) {
          skipped.push(accountId);
          continue;
        }

        if (typeof client.acceptInvite === "function") {
          await client.acceptInvite(inviteCode);
        } else if (typeof invite.accept === "function") {
          await invite.accept();
        } else {
          throw new Error("This Discord client cannot accept invites");
        }
        joined.push(accountId);
      } catch (error: unknown) {
        const detail = error instanceof Error ? error.message : "invite rejected";
        failed.push(accountLabel(accountId) + " (" + detail.slice(0, 120) + ")");
      }
    }

    const lines = [
      "xlink complete for " + inviteCode,
      "Joined: " + (joined.length ? joined.map(accountLabel).join(", ") : "none"),
      "Already joined: " + (skipped.length ? skipped.map(accountLabel).join(", ") : "none"),
      "Failed: " + (failed.length ? failed.join(", ") : "none"),
    ];
    await replyAndDelete(message, lines.join(NL));
    return;
  }
  if (command === "autoreact" || command === "ar" || command === "react") {
    const action = args[0]?.toLowerCase();
    if (action === "list" || action === "ls" || action === "status") {
      const lines = autoreactTargets.map((t, i) => {
        const accounts = t.accountCount === "all" ? "all" : String(t.accountCount);
        return (i + 1) + ". " + (t.targetLabel ?? "<@" + t.targetUserId + ">")
          + " | emoji: " + t.emojiId
          + " | accounts: " + accounts
          + (t.superReaction ? " | super" : "")
          + (t.channelId ? " | channel: " + t.channelId : "");
      });
      await replyAndDelete(message, lines.length ? "Active autoreacts:" + NL + lines.join(NL) : "No active autoreacts");
      return;
    }
    if (action === "off" || action === "stop" || action === "disable") {
      const offIds = [...String(message.content ?? "").matchAll(/<@!?(\d{5,25})>/g)].map((m) => m[1]);
      for (const arg of args.slice(1)) if (/^\d{15,25}$/.test(arg)) offIds.push(arg);
      if (offIds.length) offIds.forEach((id) => stopAutoreact(id));
      else stopAutoreact();
      await deleteControllerMessage(message);
      return;
    }

    // Collect every mentioned person (<@id> or raw IDs) so one command can add many.
    const ids = new Set<string>();
    for (const m of String(message.content ?? "").matchAll(/<@!?(\d{5,25})>/g)) ids.add(m[1]);
    for (const arg of args) if (/^\d{15,25}$/.test(arg)) ids.add(arg);
    const superReaction = args.some((value: string) => /^(?:super|burst)$/i.test(value));
    const emojiArg = args.find((value: string) => !/^(?:super|burst)$/i.test(value) && !/^<@!?\d+>$/.test(value) && !/^\d+$/.test(value) && validEmojiId(normalizeEmojiId(value)));
    const emojiId = emojiArg ? normalizeEmojiId(emojiArg) : null;
    const countArg = args.find((value: string) => /^(?:all|every|[1-9]|10)$/i.test(value));
    if (!ids.size || !emojiId) {
      await replyAndDelete(message, "Usage: xautoreact [all|count] @user @user2 ... <emoji> [super]");
      return;
    }

    try {
      for (const id of ids) {
        startAutoreact({
          targetUserId: id,
          targetLabel: "<@" + id + ">",
          emojiId,
          channelId: message.channel?.id ?? "",
          accountCount: !countArg || /^(?:all|every)$/i.test(countArg) ? "all" : Number(countArg),
          superReaction,
        });
      }
      // Silent on success: just remove the command message.
      await deleteControllerMessage(message);
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : "Invalid autoreact settings";
      await replyAndDelete(message, "Autoreact could not start: " + detail);
    }
    return;
  }
  if (command === "disconnect") {
    await replyAndDelete(message, "Primary account disconnected");
    await manager.disconnect();
  }
}

export function installCommandListener(accountId: AccountId): void {
  const client = getBotManager(accountId).getClient() as any;
  if (!client || attachedCommandClients.has(client)) return;
  attachedCommandClients.add(client);
  client.on("messageCreate", (message: any) => {
    void handleCommand(message).catch(async (error) => {
      const detail = error instanceof Error ? error.message : "Command failed";
      try {
        await replyAndDelete(message, "Command failed: " + detail);
      } catch {
        // Ignore reply failures when the source channel is unavailable.
      }
    });
  });
}

export function installPrimaryCommandListener(): void {
  installCommandListener("primary");
}

async function mirrorPrimaryReaction(reaction: any, user: any): Promise<void> {
  const primaryUserId = primaryManager().getState().userId;
  const message = reaction?.message;
  const channelId = message?.channel?.id;
  const messageId = message?.id;
  const guildId = message?.guild?.id ?? message?.channel?.guild?.id;
  const emoji = reaction?.emoji?.id ?? reaction?.emoji?.name;
  if (!primaryUserId || user?.id !== primaryUserId || !guildId || !channelId || !messageId || !emoji) return;
  // A super reaction must stay a super reaction. Mirroring it would make the
  // other accounts add a plain reaction, which is the duplicate bubble.
  const isBurst = Boolean(reaction?.burst ?? reaction?.me_burst ?? reaction?.countDetails?.burst ?? reaction?.count_details?.burst);
  if (isBurst) return;
  if (autoreactHandledMessageIds.has(messageId)) return;

  const key = messageId + ":" + String(emoji);
  if (mirroredReactionKeys.has(key)) return;
  mirroredReactionKeys.add(key);
  if (mirroredReactionKeys.size > 2000) {
    const oldest = mirroredReactionKeys.values().next().value;
    if (oldest) mirroredReactionKeys.delete(oldest);
  }
  setTimeout(() => mirroredReactionKeys.delete(key), 30000);

  await Promise.all(connectedAccountIds().map(async (accountId) => {
    if (accountId === "primary") return;
    const client = getBotManager(accountId).getClient() as any;
    if (!client) return;
    try {
      const channel = await client.channels.fetch(channelId);
      const targetMessage = await channel?.messages?.fetch(messageId);
      if (targetMessage?.react) await targetMessage.react(emoji);
    } catch {
      // One unavailable account must not prevent the other accounts from mirroring.
    }
  }));
}

export function installAccountAutomationListener(accountId: AccountId): void {
  const client = getBotManager(accountId).getClient() as any;
  if (!client || attachedAutomationClients.has(client)) return;
  attachedAutomationClients.add(client);
  client.on("messageCreate", (message: any) => {
    void handleAutoreactMessage(accountId, message).catch(() => undefined);
    // The auto welcomer is a primary-account-only feature.
    if (accountId === "primary") void handleWelcomeMessage(message).catch(() => undefined);
    if (accountId === "primary") {
      try {
        recordMention(message, primaryManager().getState().userId);
      } catch {
        // Logging a mention must never break other automations.
      }
    }
  });
  if (accountId === "primary") {
    // Welcome bots often post the plain line first and edit the embed in after.
    client.on("messageUpdate", (_old: any, updated: any) => {
      void handleWelcomeMessage(updated).catch(() => undefined);
    });
    client.on("messageReactionAdd", (reaction: any, user: any) => {
      void mirrorPrimaryReaction(reaction, user).catch(() => undefined);
    });
  }
}
