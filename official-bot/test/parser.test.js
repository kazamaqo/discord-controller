import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCommand, isCommander } from "../src/parser.js";

const USER = "123456789012345678";
const USER2 = "234567890123456789";

test("xar add with emoji and whole sv", () => {
  const cmd = parseCommand(`xar add <@${USER}> 🔥 whole sv`);
  assert.equal(cmd.action, "add");
  assert.deepEqual(cmd.targetIds, [USER]);
  assert.deepEqual(cmd.emojis, ["🔥"]);
  assert.equal(cmd.wholeServer, true);
});

test("mention glued to emoji, multiple emojis, super flag", () => {
  const cmd = parseCommand(`xar add <@${USER}>🔥💀 super`);
  assert.deepEqual(cmd.emojis, ["🔥", "💀"]);
  assert.equal(cmd.super, true);
});

test("custom server emoji", () => {
  const cmd = parseCommand(`xar add <@${USER}> <:wave:345678901234567890>`);
  assert.deepEqual(cmd.emojis, ["<:wave:345678901234567890>"]);
});

test("legacy xautoreact form, two targets", () => {
  const cmd = parseCommand(`xautoreact <@${USER}> <@${USER2}> 😭`);
  assert.equal(cmd.action, "add");
  assert.deepEqual(cmd.targetIds, [USER, USER2]);
});

test("remove / list / clear / help", () => {
  assert.deepEqual(parseCommand(`xar remove <@${USER}>`), {
    action: "remove",
    targetIds: [USER],
  });
  assert.equal(parseCommand("xar list").action, "list");
  assert.equal(parseCommand("xautoreact off").action, "clear");
  assert.equal(parseCommand("xar").action, "help");
});

test("non-commands ignored", () => {
  assert.equal(parseCommand("hello xar add"), null);
  assert.equal(parseCommand("xarrow add"), null);
});

test("add without emoji is an error, not a rule", () => {
  assert.equal(parseCommand(`xar add <@${USER}>`).action, "error");
});

test("commander check: user id wins, bots never", () => {
  const cfg = { commandUserId: USER, commandUsername: "p4xg" };
  assert.equal(isCommander({ id: USER, username: "whoever" }, cfg), true);
  assert.equal(isCommander({ id: USER2, username: "p4xg" }, cfg), false);
  assert.equal(isCommander({ id: USER, username: "p4xg", bot: true }, cfg), false);
  assert.equal(
    isCommander({ id: USER2, username: "p4xg" }, { commandUsername: "p4xg" }),
    true,
  );
});
