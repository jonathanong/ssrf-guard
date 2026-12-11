import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_DNS_TIMEOUT_MS, validateUrl } from "./validate-url.mjs";

vi.mock("node:dns", () => ({
  default: {
    promises: {
      lookup: vi.fn(),
    },
  },
}));

const { default: dns } = await import("node:dns");

describe("validateUrl default DNS timeout (mocked DNS)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("applies the default DNS timeout when neither timeoutMs nor signal is given", async () => {
    vi.useFakeTimers();
    vi.mocked(dns.promises.lookup).mockReturnValue(new Promise(() => {}) as never);

    expect(DEFAULT_DNS_TIMEOUT_MS).toBe(5000);
    const validation = validateUrl("https://hang.example.com/");
    const expectation = expect(validation).rejects.toMatchObject({
      name: "AbortError",
      message: "DNS lookup for hang.example.com timed out after 5000ms",
    });
    await vi.advanceTimersByTimeAsync(DEFAULT_DNS_TIMEOUT_MS);

    await expectation;
  });

  it("does not time out when timeoutMs is Infinity", async () => {
    vi.useFakeTimers();
    let resolveLookup: (addresses: { address: string; family: number }[]) => void = () => {};
    vi.mocked(dns.promises.lookup).mockReturnValue(
      new Promise((resolve) => {
        resolveLookup = resolve;
      }) as never,
    );

    const validation = validateUrl("https://patient.example.com/", {
      timeoutMs: Number.POSITIVE_INFINITY,
    });
    await vi.advanceTimersByTimeAsync(DEFAULT_DNS_TIMEOUT_MS * 100);
    expect(vi.getTimerCount()).toBe(0);

    resolveLookup([{ address: "93.184.216.34", family: 4 }]);
    await expect(validation).resolves.toEqual([{ address: "93.184.216.34", family: 4 }]);
  });

  it("lets an explicit timeoutMs win over the default", async () => {
    vi.useFakeTimers();
    vi.mocked(dns.promises.lookup).mockReturnValue(new Promise(() => {}) as never);

    const validation = validateUrl("https://custom.example.com/", { timeoutMs: 60_000 });
    let settled = false;
    validation.catch(() => {}).finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(DEFAULT_DNS_TIMEOUT_MS * 2);
    expect(settled).toBe(false);

    const expectation = expect(validation).rejects.toMatchObject({
      message: "DNS lookup for custom.example.com timed out after 60000ms",
    });
    await vi.advanceTimersByTimeAsync(60_000);
    await expectation;
  });

  it("does not add the default timeout when a signal is given", async () => {
    vi.useFakeTimers();
    vi.mocked(dns.promises.lookup).mockReturnValue(new Promise(() => {}) as never);

    const controller = new AbortController();
    const validation = validateUrl("https://sig.example.com/", { signal: controller.signal });
    let settled = false;
    validation.catch(() => {}).finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(DEFAULT_DNS_TIMEOUT_MS * 2);
    expect(settled).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    controller.abort();
    await expect(validation).rejects.toMatchObject({ name: "AbortError" });
  });
});
