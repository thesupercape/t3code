import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { AnyRouter } from "@tanstack/react-router";

import {
  captureGoToOrigin,
  consumeGoToReturnOnBack,
  consumeReturnNavigationGuard,
  dismissActiveGoToReturn,
  isThreadRoutePathname,
  markDirectSidebarClick,
  matchActiveGoToReturn,
  returnFromGoTo,
  shouldHandleBackShortcut,
  useGoToReturnStore,
} from "./goToReturnStore";

describe("goToReturnStore", () => {
  beforeEach(() => {
    useGoToReturnStore.getState().resetForTests();
  });

  it("stacks consecutive go-to jumps and pops each one back to its exact origin and scroll spot", () => {
    const first = captureGoToOrigin({
      fromHref: "/",
      fromPathname: "/",
      fromLabel: "Triage",
      fromScrollTop: 640,
      fromTriageItemId: "item-1",
      fromTriageItemOffset: 92,
      toHref: "/env-1/chat-a",
      toPathname: "/env-1/chat-a",
      nowMs: 1_000,
    });
    expect(first?.fromLabel).toBe("Triage");

    const second = captureGoToOrigin({
      fromHref: "/env-1/chat-a",
      fromPathname: "/env-1/chat-a",
      fromLabel: "12/16 Northwind quote",
      fromScrollTop: 420,
      toHref: "/env-1/chat-b?message=m-1",
      toPathname: "/env-1/chat-b",
      nowMs: 2_000,
    });
    expect(second?.fromLabel).toBe("12/16 Northwind quote");

    // Matches even after useThreadMessageLink strips ?message= via replace:true
    expect(
      matchActiveGoToReturn(useGoToReturnStore.getState().entries, "/env-1/chat-b", "/env-1/chat-b")
        ?.fromLabel,
    ).toBe("12/16 Northwind quote");

    const poppedSecond = consumeGoToReturnOnBack("/env-1/chat-a", "/env-1/chat-a");
    expect(poppedSecond?.fromScrollTop).toBe(420);
    expect(useGoToReturnStore.getState().pendingScrollRestore?.fromScrollTop).toBe(420);

    // First go-to return stays intact on Chat A
    expect(
      matchActiveGoToReturn(useGoToReturnStore.getState().entries, "/env-1/chat-a", "/env-1/chat-a")
        ?.fromLabel,
    ).toBe("Triage");

    const poppedFirst = consumeGoToReturnOnBack("/", "/");
    expect(poppedFirst).toMatchObject({
      fromLabel: "Triage",
      fromScrollTop: 640,
      fromTriageItemId: "item-1",
      fromTriageItemOffset: 92,
    });
    expect(useGoToReturnStore.getState().entries).toEqual([]);
  });

  it("ignores same-pathname query cleanup, draft promotions, and direct sidebar clicks", () => {
    expect(
      captureGoToOrigin({
        fromHref: "/env-1/chat-a?message=1",
        fromPathname: "/env-1/chat-a",
        fromLabel: "Chat A",
        fromScrollTop: 100,
        toHref: "/env-1/chat-a",
        toPathname: "/env-1/chat-a",
        nowMs: 1_000,
      }),
    ).toBeNull();

    expect(
      captureGoToOrigin({
        fromHref: "/draft/123",
        fromPathname: "/draft/123",
        fromLabel: "new chat",
        fromScrollTop: 0,
        toHref: "/env-1/chat-a",
        toPathname: "/env-1/chat-a",
        isReplace: true,
        nowMs: 1_500,
      }),
    ).toBeNull();

    // Explicit forward navigation leaving /section/ (e.g. clicking a chat on section list) records a return origin
    const fromSectionList = captureGoToOrigin({
      fromHref: "/section/sec-1?view=list",
      fromPathname: "/section/sec-1",
      fromLabel: "section list",
      fromScrollTop: 140,
      toHref: "/env-1/chat-picked",
      toPathname: "/env-1/chat-picked",
      isReplace: false,
      nowMs: 1_600,
    });
    expect(fromSectionList).toMatchObject({
      fromHref: "/section/sec-1?view=list",
      fromLabel: "section list",
      toPathname: "/env-1/chat-picked",
    });
    useGoToReturnStore.getState().resetForTests();

    // Promoting a draft or auto-redirecting a section route (replace) preserves the original return destination
    captureGoToOrigin({
      fromHref: "/",
      fromPathname: "/",
      fromLabel: "Triage",
      fromScrollTop: 310,
      toHref: "/section/sec-1",
      toPathname: "/section/sec-1",
      isReplace: false,
      nowMs: 1_700,
    });
    const redirected = captureGoToOrigin({
      fromHref: "/section/sec-1",
      fromPathname: "/section/sec-1",
      fromLabel: "section list",
      fromScrollTop: 0,
      toHref: "/env-1/chat-sec",
      toPathname: "/env-1/chat-sec",
      isReplace: true,
      nowMs: 1_750,
    });
    expect(redirected).toMatchObject({
      fromLabel: "Triage",
      fromScrollTop: 310,
      toPathname: "/env-1/chat-sec",
    });
    useGoToReturnStore.getState().resetForTests();

    captureGoToOrigin({
      fromHref: "/",
      fromPathname: "/",
      fromLabel: "Triage",
      fromScrollTop: 300,
      toHref: "/env-1/chat-a",
      toPathname: "/env-1/chat-a",
      nowMs: 2_000,
    });
    expect(useGoToReturnStore.getState().entries).toHaveLength(1);

    // Direct sidebar click clears stale go-to return stack
    markDirectSidebarClick(2_500);
    expect(
      captureGoToOrigin({
        fromHref: "/env-1/chat-a",
        fromPathname: "/env-1/chat-a",
        fromLabel: "Chat A",
        fromScrollTop: 50,
        toHref: "/env-1/chat-b",
        toPathname: "/env-1/chat-b",
        nowMs: 2_600,
      }),
    ).toBeNull();
    expect(useGoToReturnStore.getState().entries).toEqual([]);
  });

  it("dismisses only the top return entry and distinguishes thread routes cleanly", () => {
    captureGoToOrigin({
      fromHref: "/",
      fromPathname: "/",
      fromLabel: "Triage",
      fromScrollTop: 200,
      toHref: "/env-1/chat-a",
      toPathname: "/env-1/chat-a",
      nowMs: 1_000,
    });
    dismissActiveGoToReturn();
    expect(useGoToReturnStore.getState().entries).toEqual([]);

    expect(isThreadRoutePathname("/env-1/thread-1")).toBe(true);
    expect(isThreadRoutePathname("/")).toBe(false);
    expect(isThreadRoutePathname("/settings/general")).toBe(false);
    expect(isThreadRoutePathname("/draft/abc")).toBe(false);
    expect(isThreadRoutePathname("/section/sec-1")).toBe(false);
  });

  it("recognizes BrowserBack and Alt+ArrowLeft outside editable controls", () => {
    const fakeDoc = { querySelector: () => null } as unknown as Document;
    const altLeft = {
      key: "ArrowLeft",
      altKey: true,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      target: null,
    } as unknown as KeyboardEvent;
    expect(shouldHandleBackShortcut(altLeft, fakeDoc)).toBe(true);

    const browserBack = {
      key: "BrowserBack",
      altKey: false,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      target: null,
    } as unknown as KeyboardEvent;
    expect(shouldHandleBackShortcut(browserBack, fakeDoc)).toBe(true);

    // Dialog blocks BOTH BrowserBack and Alt+ArrowLeft
    const dialogDoc = {
      querySelector: (selector: string) => (selector.includes("dialog") ? {} : null),
    } as unknown as Document;
    expect(shouldHandleBackShortcut(browserBack, dialogDoc)).toBe(false);
    expect(shouldHandleBackShortcut(altLeft, dialogDoc)).toBe(false);

    const plainLeft = { ...altLeft, altKey: false } as unknown as KeyboardEvent;
    expect(shouldHandleBackShortcut(plainLeft, fakeDoc)).toBe(false);
  });

  it("navigates directly to fromHref when extra same-path history entries sit on top", () => {
    captureGoToOrigin({
      fromHref: "/",
      fromPathname: "/",
      fromLabel: "Triage",
      fromScrollTop: 320,
      toHref: "/env-1/chat-a",
      toPathname: "/env-1/chat-a",
      toHistoryIndex: 1,
      nowMs: 1_000,
    });
    const back = vi.fn();
    const navigate = vi.fn();
    const router = {
      state: {
        location: {
          pathname: "/env-1/chat-a",
          href: "/env-1/chat-a?message=m-2",
          state: { __TSR_index: 3 },
        },
      },
      history: { back },
      navigate,
    } as unknown as AnyRouter;

    expect(returnFromGoTo(router)).toBe(true);
    expect(back).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith({ href: "/" });
    expect(consumeReturnNavigationGuard("/env-1/other", "/env-1/other")).toBe(false);
  });
});
