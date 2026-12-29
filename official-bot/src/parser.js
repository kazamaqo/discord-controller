// Command parser for the official bot. Pure functions, unit-tested.
//
// Supported (commands only from the configured commander):
//   xar add @user <emoji...> [super] [whole sv]
//   xar remove @user
//   xar list
//   xar clear
//   xar help
// Legacy alias from the old controller:
//   xautoreact @user <emoji...> [super] [whole sv]
//   xautoreact list | xautoreact off [@user]

const CUSTOM_EMOJI = /<a?:[A-Za-z0-9_]{2,32}:\d{17,20}>/g;
const MENTION = /<@!?(\d{17,20})>/g;
// Unicode pictographs, incl. ZWJ sequences and variation selectors.
const UNICODE_EMOJI =
  /\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*/gu;

export function extractEmojis(text) {
  const found = [];
  const seen = new Set();
  const push = (value) => {
    if (!seen.has(value)) {
      seen.add(value);
      found.push(value);
    }
  };
  for (const match of text.matchAll(CUSTOM_EMOJI)) push(match[0]);
  const withoutCustom = text.replace(CUSTOM_EMOJI, " ");
  for (const match of withoutCustom.matchAll(UNICODE_EMOJI)) push(match[0]);
  return found.slice(0, 10);
}

export function extractMentions(text) {
  return [...text.matchAll(MENTION)].map((m) => m[1]);
}

/**
 * @returns {null | {action:string, targetIds?:string[], emojis?:string[],
 *   super?:boolean, wholeServer?:boolean, error?:string}}
 */
export function parseCommand(content) {
  if (typeof content !== "string") return null;
  const trimmed = content.trim();
  const lower = trimmed.toLowerCase();

  let rest = null;
  if (lower === "xar" || lower.startsWith("xar ")) {
    rest = trimmed.slice(3).trim();
  } else if (lower === "xautoreact" || lower.startsWith("xautoreact ")) {
    rest = trimmed.slice("xautoreact".length).trim();
    // Legacy form has no "add" verb: xautoreact @user emoji
    if (rest && !/^(add|remove|off|list|clear|help)\b/i.test(rest)) {
      rest = `add ${rest}`;
    }
  } else {
    return null;
  }

  if (!rest || /^help\b/i.test(rest)) return { action: "help" };
  if (/^list\b/i.test(rest)) return { action: "list" };
  if (/^clear\b/i.test(rest)) return { action: "clear" };

  const removeMatch = rest.match(/^(?:remove|off)\b(.*)$/is);
  if (removeMatch) {
    const targetIds = extractMentions(removeMatch[1]);
    if (!targetIds.length) return { action: "clear" };
    return { action: "remove", targetIds };
  }

  const addMatch = rest.match(/^add\b(.*)$/is);
  if (!addMatch) return { action: "help" };
  const args = addMatch[1];
  const targetIds = extractMentions(args);
  const emojis = extractEmojis(args);
  const superRequested = /\bsuper\b/i.test(args);
  const wholeServer = /\bwhole\s*(?:sv|server)\b/i.test(args);

  if (!targetIds.length) {
    return { action: "error", error: "Usage: xar add @user <emoji> [whole sv]" };
  }
  if (!emojis.length) {
    return { action: "error", error: "Add at least one emoji: xar add @user 🔥" };
  }
  return { action: "add", targetIds, emojis, super: superRequested, wholeServer };
}

export function isCommander(author, { commandUserId, commandUsername } = {}) {
  if (!author || author.bot) return false;
  if (commandUserId) return author.id === commandUserId;
  if (commandUsername) return author.username === commandUsername;
  return false;
}
