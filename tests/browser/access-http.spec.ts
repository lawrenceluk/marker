import { randomUUID } from "node:crypto";
import { expect, test, request as playwrightRequest } from "@playwright/test";
import { agentValue } from "../helpers/access";

test("the HTTP boundary keeps the owner UI and folder data out of guest HTML and RSC", async ({ request, baseURL }) => {
  const guest = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });
  expect((await guest.storageState()).cookies.length).toBe(0);
  const key = randomUUID();
  const content = "# A shared note\n\nHello, reader.";
  const data = { key, content, creator_id: true, creator_name: "Private folder sentinel", tags: ["hidden-tag"] };
  const write = await request.post("/api/content", { data, headers: { "x-marker-agent": agentValue } });
  expect(write.status()).toBe(200);
  const { creator_id } = await write.json();
  try {
    const url = `/?key=${key}&persist=1`;
    for (const headers of [{}, { RSC: "1" }]) {
      const ownerPage = await request.get(url, { headers });
      expect(await ownerPage.text()).toContain("Private folder sentinel");
      const readerPage = await guest.get(url, { headers });
      expect(readerPage.status()).toBe(200);
      const markup = await readerPage.text();
      expect(markup).toContain("Hello, reader.");
      expect(markup).not.toContain("Private folder sentinel");
      expect(markup).not.toContain("hidden-tag");
      expect(readerPage.headers()["cache-control"]).toContain("no-store");
    }
    const oneOff = await guest.get(`/?key=${key}`);
    expect(oneOff.url()).toContain("/n/");
    const html = await oneOff.text();
    expect(html).toContain("Hello, reader.");
    expect(html).toContain("Sign in");
    expect(html).not.toContain('aria-label="Edit"');
    expect(html).not.toContain(key);
    const folder = await guest.get(`/c?token=${creator_id}`);
    const folderHtml = await folder.text();
    expect(folderHtml).toContain("Sign in to open folders");
    expect(folderHtml).not.toContain("Private folder sentinel");
    expect(folderHtml).not.toContain("A shared note");
    expect((await guest.get("/api/creator")).status()).toBe(401);
    expect((await guest.post("/api/content", { data: { key, content: "changed" } })).status()).toBe(401);
    expect((await guest.delete("/api/content", { data: { key } })).status()).toBe(401);
    const readback = await (await guest.get(`/api/content?key=${key}`)).json();
    expect(readback.content).toBe(content);
    expect(readback.rev).toBe(1);
    expect((await request.get("/api/creator", { headers: { authorization: `Bearer ${creator_id}` } })).status()).toBe(200);
  } finally {
    await guest.dispose();
    await request.delete("/api/content", { data: { key } });
  }
});
