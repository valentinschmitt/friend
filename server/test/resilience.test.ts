import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { connectWithRetry } from "../src/db/client.js";

vi.mock("../src/bootstrap.js", () => ({ createHemyApp: vi.fn() }));
const { createHemyApp } = await import("../src/bootstrap.js");

describe("résistance aux pannes passagères", () => {
  it("réessaie la connexion à la base quand elle se réveille", async () => {
    const connect = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("Client network socket disconnected before secure TLS connection was established"))
      .mockRejectedValueOnce(new Error("ECONNRESET"))
      .mockResolvedValueOnce("connexion");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(connectWithRetry({ connect }, { delayMs: 1 })).resolves.toBe("connexion");
    expect(connect).toHaveBeenCalledTimes(3);
  });

  it("abandonne après le nombre d'essais prévu", async () => {
    const connect = vi.fn<() => Promise<string>>().mockRejectedValue(new Error("base injoignable"));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(connectWithRetry({ connect }, { attempts: 3, delayMs: 1 })).rejects.toThrow("base injoignable");
    expect(connect).toHaveBeenCalledTimes(3);
  });

  it("ne reste pas bloqué après un démarrage raté : la requête suivante réessaie", async () => {
    const hemy = new Hono().get("/health", (c) => c.json({ ok: true }));
    vi.mocked(createHemyApp)
      .mockRejectedValueOnce(new Error("Client network socket disconnected"))
      .mockResolvedValueOnce({ app: hemy } as Awaited<ReturnType<typeof createHemyApp>>);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const { default: entry } = await import("../src/index.js");
    const first = await entry.fetch(new Request("http://hemy/health"));
    expect(first.status).toBe(503);
    expect(await first.json()).toEqual({ error: "Serveur indisponible : Client network socket disconnected" });

    const second = await entry.fetch(new Request("http://hemy/health"));
    expect(second.status).toBe(200);
    expect(createHemyApp).toHaveBeenCalledTimes(2);

    // Une fois prêt, le serveur n'est plus reconstruit.
    await entry.fetch(new Request("http://hemy/health"));
    expect(createHemyApp).toHaveBeenCalledTimes(2);
  });
});
