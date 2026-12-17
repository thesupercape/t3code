import * as Effect from "effect/Effect";
import { beforeEach, expect, vi } from "vite-plus/test";
import { it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";

const native = vi.hoisted(() => ({
  setBadgeCount: vi.fn(),
  setOverlayIcon: vi.fn(),
  isDestroyed: vi.fn(() => false),
  getFocusedWindow: vi.fn(() => null as object | null),
  image: { isEmpty: vi.fn(() => false) },
  createFromDataURL: vi.fn(),
  webContents: { send: vi.fn() },
  listeners: new Map<string, () => void>(),
}));
vi.mock("electron", () => ({
  app: {
    setBadgeCount: native.setBadgeCount,
    on: (event: string, listener: () => void) => native.listeners.set(event, listener),
    removeListener: (event: string) => native.listeners.delete(event),
  },
  BrowserWindow: {
    getFocusedWindow: native.getFocusedWindow,
    getAllWindows: () => [native],
  },
  nativeImage: { createFromDataURL: native.createFromDataURL },
}));

import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { installNotificationBadge } from "./notificationBadge.ts";

const badge = { count: 2, image: "data:image/png;base64,aGVsbG8=" };

beforeEach(() => {
  vi.clearAllMocks();
  native.getFocusedWindow.mockReturnValue(null);
  native.isDestroyed.mockReturnValue(false);
  native.image.isEmpty.mockReturnValue(false);
  native.createFromDataURL.mockReturnValue(native.image);
  native.setBadgeCount.mockImplementation(() => true);
  native.listeners.clear();
});

it.effect("validates IPC and clears on native focus, quit, and disposal", () =>
  Effect.gen(function* () {
    const handlers = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* installNotificationBadge();
        const handler = handlers.get("desktop:set-notification-badge")!;
        const event = { sender: { id: 1 } };
        for (const invalid of [
          { ...badge, count: -1 },
          { ...badge, count: 0.5 },
          { ...badge, count: Infinity },
          { ...badge, image: "https://example.com/icon.png" },
          { ...badge, image: `data:image/png;base64,${"a".repeat(16_384)}` },
        ]) {
          yield* Effect.promise(() => expect(handler(event, invalid)).rejects.toBeDefined());
        }
        expect(native.setBadgeCount).not.toHaveBeenCalled();
        yield* Effect.promise(() => Promise.resolve(handler(event, badge)));
        expect(native.setBadgeCount).toHaveBeenLastCalledWith(2);
        native.listeners.get("browser-window-focus")!();
        expect(native.setBadgeCount).toHaveBeenLastCalledWith(0);
        expect(native.webContents.send).toHaveBeenCalledWith("desktop:set-notification-badge");
        native.getFocusedWindow.mockReturnValue({});
        yield* Effect.promise(() => Promise.resolve(handler(event, badge)));
        expect(native.setBadgeCount).toHaveBeenLastCalledWith(0);
        expect(native.webContents.send).toHaveBeenCalledTimes(2);
        yield* Effect.promise(() => Promise.resolve(handler(event, { count: 0, image: null })));
        expect(native.webContents.send).toHaveBeenCalledTimes(2);
        native.getFocusedWindow.mockReturnValue(null);
        yield* Effect.promise(() => Promise.resolve(handler(event, badge)));
        native.listeners.get("before-quit")!();
        expect(native.setBadgeCount).toHaveBeenLastCalledWith(0);
      }),
    ).pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provide([
        ElectronApp.layer,
        DesktopIpc.layerTest({
          handle: (channel, handler) => {
            handlers.set(channel, handler);
          },
          removeHandler: (channel) => {
            handlers.delete(channel);
          },
          on: vi.fn(),
          removeAllListeners: vi.fn(),
        }),
      ]),
    );
    expect(native.setBadgeCount).toHaveBeenLastCalledWith(0);
    expect(native.listeners.size).toBe(0);
    expect(handlers.size).toBe(0);
  }),
);

it.effect("keeps persistent Needs-you triage badge across window focus and clears on quit", () =>
  Effect.gen(function* () {
    const handlers = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* installNotificationBadge();
        const handler = handlers.get("desktop:set-notification-badge")!;
        const event = { sender: { id: 1 } };

        // Focused window still displays the persistent triage Needs-you count.
        native.getFocusedWindow.mockReturnValue({});
        yield* Effect.promise(() =>
          Promise.resolve(handler(event, { count: 7, persistentCount: 7, image: null })),
        );
        expect(native.setBadgeCount).toHaveBeenLastCalledWith(7);

        // Focusing again keeps the persistent triage count while clearing transient chat alerts.
        native.listeners.get("browser-window-focus")!();
        expect(native.setBadgeCount).toHaveBeenLastCalledWith(7);

        // Unfocused window shows combined count (triage + transient chat).
        native.getFocusedWindow.mockReturnValue(null);
        yield* Effect.promise(() =>
          Promise.resolve(handler(event, { count: 9, persistentCount: 7, image: null })),
        );
        expect(native.setBadgeCount).toHaveBeenLastCalledWith(9);

        // Clearing persistent count to 0 clears the dock badge immediately.
        native.getFocusedWindow.mockReturnValue({});
        yield* Effect.promise(() =>
          Promise.resolve(handler(event, { count: 0, persistentCount: 0, image: null })),
        );
        expect(native.setBadgeCount).toHaveBeenLastCalledWith(0);

        // Quit always resets badge to 0 even when persistent count is active.
        yield* Effect.promise(() =>
          Promise.resolve(handler(event, { count: 4, persistentCount: 4, image: null })),
        );
        expect(native.setBadgeCount).toHaveBeenLastCalledWith(4);
        native.listeners.get("before-quit")!();
        expect(native.setBadgeCount).toHaveBeenLastCalledWith(0);
      }),
    ).pipe(
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provide([
        ElectronApp.layer,
        DesktopIpc.layerTest({
          handle: (channel, handler) => {
            handlers.set(channel, handler);
          },
          removeHandler: (channel) => {
            handlers.delete(channel);
          },
          on: vi.fn(),
          removeAllListeners: vi.fn(),
        }),
      ]),
    );
  }),
);

it.effect(
  "preserves distinct persistentImage on win32 when focus clears transient chat count",
  () =>
    Effect.gen(function* () {
      const handlers = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
      const combinedImg = "data:image/png;base64,QUFBQQ==";
      const persistentImg = "data:image/png;base64,QkJCQg==";
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* installNotificationBadge();
          const handler = handlers.get("desktop:set-notification-badge")!;
          const event = { sender: { id: 1 } };

          native.getFocusedWindow.mockReturnValue(null);
          yield* Effect.promise(() =>
            Promise.resolve(
              handler(event, {
                count: 9,
                persistentCount: 7,
                image: combinedImg,
                persistentImage: persistentImg,
              }),
            ),
          );
          expect(native.createFromDataURL).toHaveBeenLastCalledWith(combinedImg);
          expect(native.setOverlayIcon).toHaveBeenLastCalledWith(
            native.image,
            "9 items needing attention",
          );

          native.getFocusedWindow.mockReturnValue({});
          native.listeners.get("browser-window-focus")!();
          expect(native.createFromDataURL).toHaveBeenLastCalledWith(persistentImg);
          expect(native.setOverlayIcon).toHaveBeenLastCalledWith(
            native.image,
            "7 items needing attention",
          );
        }),
      ).pipe(
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provide([
          ElectronApp.layer,
          DesktopIpc.layerTest({
            handle: (channel, handler) => {
              handlers.set(channel, handler);
            },
            removeHandler: (channel) => {
              handlers.delete(channel);
            },
            on: vi.fn(),
            removeAllListeners: vi.fn(),
          }),
        ]),
      );
    }),
);
