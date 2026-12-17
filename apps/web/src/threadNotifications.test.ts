import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const SOUND_SECONDS = 0.6;

const audio = { currentTime: 0, started: 0 };

class FakeAudioContext {
  state = "running";
  destination = {};
  get currentTime() {
    return audio.currentTime;
  }
  resume() {
    return Promise.resolve();
  }
  decodeAudioData() {
    return Promise.resolve({ duration: SOUND_SECONDS });
  }
  createBufferSource() {
    return {
      buffer: null,
      connect() {},
      start() {
        audio.started += 1;
      },
    };
  }
}

async function loadUnlocked() {
  const notifications = await import("./threadNotifications");
  notifications.unlockNotificationAudio();
  return notifications;
}

beforeEach(() => {
  vi.resetModules();
  audio.currentTime = 0;
  audio.started = 0;
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(0) })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("playNotificationSound", () => {
  it("preloads both sounds on unlock and reuses them for playback", async () => {
    const { unlockNotificationAudio, playNotificationSound } = await loadUnlocked();
    expect(fetch).toHaveBeenCalledTimes(2);
    unlockNotificationAudio();
    await playNotificationSound("completion", () => true);
    await playNotificationSound("input", () => true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(audio.started).toBe(2);
  });
});

describe("setTriageNotificationBadge", () => {
  it("composes triage Needs-you count with transient chat badge count on desktopBridge", async () => {
    const setBadge = vi.fn(async () => undefined);
    vi.stubGlobal("window", {
      desktopBridge: {
        getClientPlatform: () => "darwin",
        setNotificationBadge: setBadge,
      },
    });
    const notifications = await import("./threadNotifications");
    notifications.setTriageNotificationBadge(6);
    expect(setBadge).toHaveBeenLastCalledWith({ count: 6, persistentCount: 6, image: null });

    notifications.setNotificationBadge(2);
    expect(setBadge).toHaveBeenLastCalledWith({ count: 8, persistentCount: 6, image: null });

    // Clearing transient chat notifications keeps the persistent triage count.
    notifications.setNotificationBadge(0);
    expect(setBadge).toHaveBeenLastCalledWith({ count: 6, persistentCount: 6, image: null });

    // Clearing triage items drops both to 0.
    notifications.setTriageNotificationBadge(0);
    expect(setBadge).toHaveBeenLastCalledWith({ count: 0, persistentCount: 0, image: null });
  });
});
