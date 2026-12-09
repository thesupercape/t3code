// @effect-diagnostics nodeBuiltinImport:off -- Use an isolated preference directory for the persistence check.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import { readTodayPreferences, saveTodayPreferences } from "./TodayPreferences.ts";

it("saves pins, colors, and the dragon together across independent readers", async () => {
  const stateDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-today-preferences-"));
  const clients = [
    { key: "alpha", name: "HT AL Alpha" },
    { key: "beta", name: "HT BE Beta" },
  ];
  expect(await readTodayPreferences(stateDir)).toEqual({ revision: 0, pins: [], dragon: "egg" });
  await Promise.all(
    clients.map(({ key }) => saveTodayPreferences(stateDir, { action: "pin", key }, clients)),
  );
  await Promise.all([
    saveTodayPreferences(stateDir, { action: "color", key: "alpha", color: "orange" }, []),
    saveTodayPreferences(stateDir, { action: "dragon", dragon: "lavender" }, []),
  ]);
  expect(await readTodayPreferences(stateDir)).toEqual({
    revision: 4,
    pins: [
      { ...clients[0], color: "orange" },
      { ...clients[1], color: "green" },
    ],
    dragon: "lavender",
  });
  expect((await NodeFSP.stat(NodePath.join(stateDir, "today-preferences.json"))).mode & 0o777).toBe(
    0o600,
  );
  await saveTodayPreferences(stateDir, { action: "unpin", key: "alpha" }, []);
  await saveTodayPreferences(stateDir, { action: "color", key: "alpha", color: "yellow" }, []);
  expect(await readTodayPreferences(stateDir)).toEqual({
    revision: 5,
    pins: [{ ...clients[1], color: "green" }],
    dragon: "lavender",
  });
});
