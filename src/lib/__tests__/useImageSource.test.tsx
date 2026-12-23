// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const MB = 1024 * 1024;
const reads: string[] = [];
vi.mock("@/lib/ipc", () => ({
  invoke: async (_cmd: string, { path }: { path: string }) => {
    reads.push(path);
    return new ArrayBuffer(30 * MB);
  },
}));

const { useImageSource } = await import("@/lib/useImageSource");

const revoked: string[] = [];
let made = 0;

function Picture({ src }: { src: string }) {
  const source = useImageSource(src);
  return <p data-testid={src}>{source.state === "ready" ? source.url : source.state}</p>;
}
const urlOf = (src: string) => screen.getByTestId(src).textContent!;
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(20)));
const later = () => act(async () => void (await vi.advanceTimersByTimeAsync(6000)));

beforeEach(() => {
  vi.useFakeTimers();
  reads.length = 0;
  revoked.length = 0;
  URL.createObjectURL = () => `blob:${++made}`;
  URL.revokeObjectURL = (url) => void revoked.push(url);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the images of the chats", () => {
  it("lets go of the oldest nobody shows, and never of one on the page", async () => {
    const all = ["C:/a/1.png", "C:/a/2.png", "C:/a/3.png", "C:/a/4.png"];
    const { rerender } = render(<>{all.map((s) => <Picture key={s} src={s} />)}</>);
    await settle();
    const urls = all.map(urlOf);
    expect(urls.every((u) => u.startsWith("blob:"))).toBe(true);
    await later();
    // Over the limit, but all of them are being shown.
    expect(revoked).toEqual([]);

    rerender(<Picture key={all[3]} src={all[3]} />);
    await later();
    expect(revoked).toEqual([urls[0]]);
    expect(urlOf(all[3])).toBe(urls[3]);

    // One that was let go is read again; one that wasn't, isn't.
    reads.length = 0;
    rerender(<>{[all[3], all[0], all[2]].map((s) => <Picture key={s} src={s} />)}</>);
    await settle();
    expect(reads).toEqual([all[0]]);
    expect(urlOf(all[2])).toBe(urls[2]);
    expect(revoked).not.toContain(urlOf(all[0]));
  });

  it("keeps an image that goes from one chat to another, and reads it once for two pictures", async () => {
    const src = "C:/b/logo.png";
    const { rerender } = render(<><Picture key="one" src={src} /></>);
    await settle();
    const url = urlOf(src);
    rerender(<><Picture key="two" src={src} /></>);
    expect(urlOf(src)).toBe(url);
    await later();
    expect(revoked).not.toContain(url);

    reads.length = 0;
    const twice = "C:/b/dos.png";
    cleanup();
    render(<><Picture src={twice} /><div>{[1, 2].map((n) => <Picture key={n} src={twice} />)}</div></>);
    await settle();
    expect(new Set(screen.getAllByTestId(twice).map((el) => el.textContent)).size).toBe(1);
  });
});
