// @effect-diagnostics nodeBuiltinImport:off -- The private preference file lives alongside T3 state.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  TodayPreferences,
  type TodayClient,
  type TodayPreferencesChange,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(TodayPreferences));
const filename = "today-preferences.json";
const writes = new Map<string, Promise<TodayPreferences>>();

export async function readTodayPreferences(stateDir: string): Promise<TodayPreferences> {
  try {
    return decode(await NodeFSP.readFile(NodePath.join(stateDir, filename), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { revision: 0, pins: [], dragon: "egg" };
  }
}

export async function saveTodayPreferences(
  stateDir: string,
  change: Exclude<TodayPreferencesChange, { action: "claimHatch" }>,
  clients: readonly Pick<TodayClient, "key" | "name">[],
) {
  const previous = writes.get(stateDir);
  const update = async () => {
    const current = await readTodayPreferences(stateDir);
    const next = { ...current, revision: current.revision + 1 };
    switch (change.action) {
      case "dragon":
        // Keep the 277 preference readable after rollback. New choices live in the collection.
        if (change.dragon !== "egg" && change.dragon !== "lavender") return current;
        if (current.dragon === change.dragon) return current;
        next.dragon = change.dragon;
        break;
      case "pin": {
        if (current.pins.some((pin) => pin.key === change.key)) return current;
        const client = clients.find((item) => item.key === change.key);
        if (!client) throw new Error("Client section is unavailable");
        next.pins = [...current.pins, { key: client.key, name: client.name, color: "green" }];
        break;
      }
      case "color":
        if (!current.pins.some((pin) => pin.key === change.key && pin.color !== change.color))
          return current;
        next.pins = current.pins.map((pin) =>
          pin.key === change.key ? { ...pin, color: change.color } : pin,
        );
        break;
      case "unpin":
        next.pins = current.pins.filter((pin) => pin.key !== change.key);
        if (next.pins.length === current.pins.length) return current;
        break;
    }
    const temporary = NodePath.join(stateDir, `.today-preferences-${NodeCrypto.randomUUID()}.json`);
    await NodeFSP.writeFile(temporary, JSON.stringify(next) + "\n", { flag: "wx", mode: 0o600 });
    await NodeFSP.rename(temporary, NodePath.join(stateDir, filename));
    return next;
  };
  const pending = previous ? previous.then(update, update) : update();
  writes.set(stateDir, pending);
  try {
    return await pending;
  } finally {
    if (writes.get(stateDir) === pending) writes.delete(stateDir);
  }
}
