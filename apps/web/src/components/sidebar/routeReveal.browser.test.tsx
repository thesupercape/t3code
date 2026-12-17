import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { type SidebarRouteReveal, useActiveRowReveal, useNavigationReveal } from "./routeReveal";

const ROW_HEIGHT_PX = 24;

function RevealList(props: {
  readonly reveal: SidebarRouteReveal;
  readonly rowKeys: ReadonlyArray<string>;
  readonly activeKey: string | null;
}) {
  const revealActiveRow = useRowReveal(props.reveal, props.activeKey);
  return (
    <ul aria-label="Threads" style={{ height: ROW_HEIGHT_PX * 4, overflowY: "auto", margin: 0 }}>
      {props.rowKeys.map((key) => (
        <li
          key={key}
          ref={key === props.activeKey ? (row) => revealActiveRow(row, key) : undefined}
          tabIndex={-1}
          style={{ height: ROW_HEIGHT_PX }}
        >
          {key}
        </li>
      ))}
    </ul>
  );
}

// The route arrives as the activeKey prop; a null key stands for a page with no chat.
function useRowReveal(reveal: SidebarRouteReveal, activeKey: string | null) {
  useNavigationReveal({
    reveal,
    navKey: activeKey ?? "page:/",
    routeThreadKey: activeKey,
    resolveTarget: () => null,
  });
  return useActiveRowReveal(reveal, activeKey);
}

const offCenter = (row: HTMLElement, list: HTMLElement) => {
  const box = row.getBoundingClientRect();
  const frame = list.getBoundingClientRect();
  return Math.abs(box.top + box.height / 2 - (frame.top + frame.height / 2));
};

const rowKeys = (count: number) => Array.from({ length: count }, (_, index) => `thread-${index}`);
const newReveal = (): SidebarRouteReveal => ({ observedKey: null, pendingKey: null });

describe("useActiveRowReveal", () => {
  it("centers an off-screen row when the user goes to its chat", async () => {
    const reveal = newReveal();
    const keys = rowKeys(50);
    await using screen = await render(
      <RevealList reveal={reveal} rowKeys={keys} activeKey="thread-0" />,
      // No router: the route arrives as the activeKey prop.
      { router: false },
    );
    const target = screen.getByText("thread-40", { exact: true });
    await expect.element(target).not.toBeInViewport();

    await screen.rerender(<RevealList reveal={reveal} rowKeys={keys} activeKey="thread-40" />);

    await expect.element(target).toBeInViewport();
    const list = screen.getByRole("list", { name: "Threads" }).element() as HTMLElement;
    expect(offCenter(target.element() as HTMLElement, list)).toBeLessThan(2);
  });

  it("never scrolls when rows change while the same chat stays open", async () => {
    using _timers = fakeTimers();
    const reveal = newReveal();
    await using screen = await render(
      <RevealList reveal={reveal} rowKeys={rowKeys(50)} activeKey="thread-40" />,
      { router: false },
    );
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(reveal.pendingKey).toBeNull();
    const list = screen.getByRole("list", { name: "Threads" }).element() as HTMLElement;
    list.scrollTop = 0;
    using scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");

    // New messages and agent work re-render and add rows; the route is unchanged.
    await screen.rerender(
      <RevealList reveal={reveal} rowKeys={rowKeys(60)} activeKey="thread-40" />,
    );
    await act(async () => vi.advanceTimersByTimeAsync(5_000));

    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(list.scrollTop).toBe(0);
  });

  it("reveals the active row when it mounts after the shells arrive", async () => {
    const reveal = newReveal();
    // The route already names the thread, but its environment's shells have not
    // listed it yet.
    await using screen = await render(
      <RevealList reveal={reveal} rowKeys={rowKeys(5)} activeKey="thread-40" />,
      // No router: the route arrives as the activeKey prop.
      { router: false },
    );
    await expect.element(screen.getByText("thread-4", { exact: true })).toBeInTheDocument();

    await screen.rerender(
      <RevealList reveal={reveal} rowKeys={rowKeys(50)} activeKey="thread-40" />,
    );

    await expect.element(screen.getByText("thread-40", { exact: true })).toBeInViewport();
  });

  it("reveals a distant row nested inside a content-visibility:auto item, including after a hidden sheet opens", async () => {
    function SkippedContentList(props: {
      readonly reveal: SidebarRouteReveal;
      readonly rowKeys: ReadonlyArray<string>;
      readonly activeKey: string | null;
      readonly initiallyHidden?: boolean;
    }) {
      const revealActiveRow = useRowReveal(props.reveal, props.activeKey);
      return (
        <div
          data-testid="sheet-wrapper"
          style={props.initiallyHidden ? { display: "none" } : undefined}
        >
          <ul
            aria-label="Threads"
            style={{ height: ROW_HEIGHT_PX * 4, overflowY: "auto", margin: 0, padding: 0 }}
          >
            {props.rowKeys.map((key) => (
              <li
                key={key}
                data-thread-item={key}
                style={{
                  listStyle: "none",
                  contentVisibility: "auto",
                  containIntrinsicSize: `auto ${ROW_HEIGHT_PX}px`,
                }}
              >
                <div
                  ref={key === props.activeKey ? (row) => revealActiveRow(row, key) : undefined}
                  style={{ height: ROW_HEIGHT_PX }}
                >
                  {key}
                </div>
              </li>
            ))}
          </ul>
        </div>
      );
    }

    const errors: string[] = [];
    const onError = (event: ErrorEvent) => errors.push(event.message);
    window.addEventListener("error", onError);
    try {
      const keys = rowKeys(200);
      const reveal = newReveal();
      {
        await using screen = await render(
          <SkippedContentList reveal={reveal} rowKeys={keys} activeKey="thread-0" />,
          { router: false },
        );

        await screen.rerender(
          <SkippedContentList reveal={reveal} rowKeys={keys} activeKey="thread-180" />,
        );
        await expect.element(screen.getByText("thread-180", { exact: true })).toBeInViewport();
        expect(reveal.pendingKey).toBeNull();
      }

      // Mount a fresh list at scrollTop=0 so the distant row stays skipped by content-visibility:auto
      // when the kept-mounted narrow sheet opens without re-rendering rows.
      const sheetReveal = newReveal();
      using getClientRects = vi.spyOn(Element.prototype, "getClientRects");
      await using sheetScreen = await render(
        <SkippedContentList
          reveal={sheetReveal}
          rowKeys={keys}
          activeKey="thread-190"
          initiallyHidden
        />,
        { router: false },
      );
      await vi.waitFor(() => expect(getClientRects).toHaveBeenCalled());
      expect(sheetReveal.pendingKey).toBe("thread-190");

      const wrapper = sheetScreen.getByTestId("sheet-wrapper").element() as HTMLElement;
      wrapper.style.display = "";
      await expect.element(sheetScreen.getByText("thread-190", { exact: true })).toBeInViewport();
      expect(sheetReveal.pendingKey).toBeNull();
      expect(errors).toEqual([]);
    } finally {
      window.removeEventListener("error", onError);
    }
  });
});
