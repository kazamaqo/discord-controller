import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";

const path = new URL("../src/lib/command-listener.ts", import.meta.url);
const source = stripTypeScriptTypes(await readFile(path, "utf8"))
  .replace(/^import .* from "\.\/(?:bot-manager|music-manager|welcomer|mention-log)";\n/gm, "");
let sequence = 0;

async function fixture() {
  const listeners = new Map();
  const key = `__autoreactTest${sequence++}`;
  const client = {
    token: "test-token",
    on(event, callback) {
      const callbacks = listeners.get(event) ?? [];
      callbacks.push(callback);
      listeners.set(event, callbacks);
    },
  };
  const manager = {
    getState: () => ({ connected: true, userId: "123456789012345" }),
    getClient: () => client,
  };
  globalThis[key] = {
    ACCOUNT_IDS: ["primary"],
    getBotManager: () => manager,
    getAccountSummaries: () => [],
    getMusicManager: () => ({}),
    handleWelcomeMessage: async () => {},
    clearMentions: () => {},
    mentionChunks: () => [],
    recordMention: () => {},
  };
  const bindings = `const { ACCOUNT_IDS, getBotManager, getAccountSummaries, getMusicManager, handleWelcomeMessage, clearMentions, mentionChunks, recordMention } = globalThis[${JSON.stringify(key)}];\n`;
  const module = await import(`data:text/javascript;base64,${Buffer.from(bindings + source).toString("base64")}#${key}`);
  delete globalThis[key];
  module.installPrimaryCommandListener();
  module.installAccountAutomationListener("primary");

  async function emit(message) {
    for (const callback of listeners.get("messageCreate") ?? []) callback(message);
    for (let i = 0; i < 20; i += 1) await new Promise(resolve => setImmediate(resolve));
  }

  return {
    async command(content) {
      await emit({
        id: `command-${sequence++}`,
        content,
        author: { id: "123456789012345" },
        channel: {
          id: "234567890123456",
          send: async () => {},
        },
        delete: async () => {},
      });
    },
    emit,
  };
}

function message() {
  return {
    id: "345678901234567",
    author: { id: "111111111111111" },
    channel: { id: "234567890123456" },
  };
}

test("autoreact sends a normal reaction through the message listener", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    return { ok: true, status: 204 };
  };
  try {
    const f = await fixture();
    await f.command("xautoreact <@111111111111111> 😀");
    await f.emit(message());

    assert.equal(requests.length, 1);
    assert.match(requests[0].url, /\/reactions\/%F0%9F%98%80\/@me\?location=Message$/);
    assert.equal(requests[0].options.headers.Authorization, "test-token");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a temporary Nitro lookup failure does not disable later super reactions", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    const requestUrl = String(url);
    requests.push({ url: requestUrl, options });
    if (requestUrl.endsWith("/users/@me")) {
      if (requests.filter(request => request.url.endsWith("/users/@me")).length === 1) {
        return { ok: false, status: 503 };
      }
      return { ok: true, status: 200, json: async () => ({ premium_type: 2 }) };
    }
    return { ok: true, status: 204 };
  };
  try {
    const f = await fixture();
    await f.command("xautoreact <@111111111111111> 😀 super");
    await f.emit(message());

    const reaction = requests.find(request => request.url.includes("/reactions/"));
    assert.ok(reaction, "expected a reaction request after the Nitro lookup recovered");
    assert.match(reaction.url, /\/reactions\/%F0%9F%98%80\/@me\?location=Message&type=1$/);
    assert.equal(reaction.options.headers.Authorization, "test-token");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
