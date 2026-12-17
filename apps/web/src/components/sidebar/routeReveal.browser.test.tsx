import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { type SidebarRouteReveal, useActiveRowReveal } from "./routeReveal";

const ROW_HEIGHT_PX = 24;

function RevealList(props: {
  readonly reveal: SidebarRouteReveal;
  readonly rowKeys: ReadonlyArray<string>;
  readonly activeKey: string | null;
  readonly inPlace?: boolean;
}) {
  const revealActiveRow = useActiveRowReveal(props.reveal, props.activeKey, props.inPlace);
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

const rowKeys = (count: number) => Array.from({ length: count }, (_, index) => `thread-${index}`);
const newReveal = (): SidebarRouteReveal => ({ observedKey: null, pendingKey: null });

describe("useActiveRowReveal", () => {
  it("keeps the sidebar scroll position when a route opens an off-screen thread", async () => {
    const reveal = newReveal();
    const keys = rowKeys(50);
    await using screen = await render(
      <RevealList reveal={reveal} rowKeys={keys} activeKey="thread-0" />,
      { router: false },
    );
    const list = screen.getByRole("list", { name: "Threads" }).element() as HTMLElement;
    list.scrollTop = 120;
    using scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");

    await screen.rerender(<RevealList reveal={reveal} rowKeys={keys} activeKey="thread-40" />);

    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(list.scrollTop).toBe(120);
    expect(reveal.pendingKey).toBeNull();
  });

  it("never snaps when late-arriving shells mount the active row", async () => {
    const reveal = newReveal();
    await using screen = await render(
      <RevealList reveal={reveal} rowKeys={rowKeys(5)} activeKey="thread-40" />,
      { router: false },
    );
    using scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");

    await screen.rerender(
      <RevealList reveal={reveal} rowKeys={rowKeys(50)} activeKey="thread-40" />,
    );

    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(reveal.pendingKey).toBeNull();
  });
});
