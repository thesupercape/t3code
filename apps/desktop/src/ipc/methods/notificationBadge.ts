import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { SET_NOTIFICATION_BADGE_CHANNEL } from "../channels.ts";

const BadgeImage = Schema.NullOr(
  Schema.String.check(
    Schema.isMaxLength(16_384),
    Schema.isPattern(/^data:image\/png;base64,[a-z0-9+/]+={0,2}$/i),
  ),
);

const NotificationBadge = Schema.Struct({
  count: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2_147_483_647 })),
  persistentCount: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2_147_483_647 })),
  ),
  image: BadgeImage,
  persistentImage: Schema.optionalKey(BadgeImage),
});

function applyNotificationBadge(
  platform: NodeJS.Platform,
  { count, image }: { count: number; image: string | null },
  allowWhenFocused = false,
): void {
  try {
    if (!allowWhenFocused && Electron.BrowserWindow.getFocusedWindow()) count = 0;
    if (platform === "win32") {
      const overlay = count > 0 && image ? Electron.nativeImage.createFromDataURL(image) : null;
      for (const window of Electron.BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.setOverlayIcon(
            overlay?.isEmpty() ? null : overlay,
            count > 0 ? `${count} items needing attention` : "",
          );
        }
      }
    } else if (platform === "darwin" || platform === "linux") {
      Electron.app.setBadgeCount(count);
    }
  } catch (error) {
    Effect.runSync(Effect.logWarning("Could not update notification badge", error));
  }
}

export const installNotificationBadge = Effect.fn("desktop.ipc.installNotificationBadge")(
  function* () {
    const ipc = yield* DesktopIpc.DesktopIpc;
    const app = yield* ElectronApp.ElectronApp;
    const platform = yield* HostProcess.Platform;
    let persistentBadge: { count: number; image: string | null } = { count: 0, image: null };
    const notifyClear = () => {
      for (const window of Electron.BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send(SET_NOTIFICATION_BADGE_CHANNEL);
      }
    };
    const clearTransient = () => {
      applyNotificationBadge(platform, persistentBadge, persistentBadge.count > 0);
      notifyClear();
    };
    const clearAll = () => {
      persistentBadge = { count: 0, image: null };
      applyNotificationBadge(platform, { count: 0, image: null }, true);
      notifyClear();
    };
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: SET_NOTIFICATION_BADGE_CHANNEL,
        payload: NotificationBadge,
        result: Schema.Void,
        handler: (badge) =>
          Effect.sync(() => {
            if (badge.persistentCount !== undefined) {
              persistentBadge = {
                count: badge.persistentCount,
                image:
                  badge.persistentCount > 0
                    ? badge.persistentImage !== undefined
                      ? badge.persistentImage
                      : badge.count === badge.persistentCount
                        ? badge.image
                        : null
                    : null,
              };
            }
            const focused = Boolean(Electron.BrowserWindow.getFocusedWindow());
            if (focused) {
              if (badge.count > persistentBadge.count) {
                clearTransient();
              } else {
                applyNotificationBadge(platform, persistentBadge, persistentBadge.count > 0);
              }
            } else {
              const effectiveCount = Math.max(badge.count, persistentBadge.count);
              applyNotificationBadge(
                platform,
                { count: effectiveCount, image: badge.image ?? persistentBadge.image },
                false,
              );
            }
          }),
      }),
    );
    yield* app.on("browser-window-focus", clearTransient);
    yield* app.on("before-quit", clearAll);
    yield* Effect.addFinalizer(() => Effect.sync(clearAll));
  },
);
