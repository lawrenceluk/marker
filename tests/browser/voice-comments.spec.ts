import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

/** A second of tone. The mock provider supplies the words; this proves real microphone audio is sent. */
function toneFile() {
  const rate = 48_000, samples = Buffer.alloc(rate * 2), header = Buffer.alloc(44);
  for (let i = 0; i < rate; i++) samples.writeInt16LE(Math.round(Math.sin(i / 17) * 12_000), i * 2);
  header.write("RIFF", 0); header.writeUInt32LE(36 + samples.length, 4); header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write("data", 36); header.writeUInt32LE(samples.length, 40);
  const path = join(mkdtempSync(join(tmpdir(), "marker-voice-")), "tone.wav");
  writeFileSync(path, Buffer.concat([header, samples]));
  return path;
}

test.use({
  launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${toneFile()}`] },
});
test.skip(({ browserName }) => browserName !== "chromium", "Fake microphones and a V key are Chromium desktop only");

const MOCK = "http://127.0.0.1:17384";
const content = "# Synthetic plan\n\nTry **a little text** and more.\n\nAnother paragraph.";
let count = 0;

async function openNote(page: Page, replies: unknown[], text = content) {
  // Every track the page opens, so tests can prove the microphone goes off.
  await page.addInitScript(() => {
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    const tracks: MediaStreamTrack[] = [];
    Object.assign(window, { testTracks: tracks });
    navigator.mediaDevices.getUserMedia = async constraints => {
      const stream = await open(constraints);
      tracks.push(...stream.getTracks());
      return stream;
    };
  });
  const key = `voice-${Date.now()}-${count++}`;
  await page.request.post(`${MOCK}/next`, { data: replies });
  await page.request.post("/api/content", { data: { key, content: text } });
  await page.goto(`/?key=${key}&persist=1`);
  await expect(page.getByRole("button", { name: "Comments (0 open)", exact: true })).toBeVisible();
  return {
    comments: async () => (await (await page.request.get(`/api/comments?key=${key}&status=all`)).json()).comments,
    calls: async () => (await page.request.get(`${MOCK}/calls`)).json(),
    edit: async (next: string) => {
      const { rev } = await (await page.request.get(`/api/comments?key=${key}`)).json();
      expect((await page.request.post("/api/content", { data: { key, if_rev: rev, content: next } })).ok()).toBe(true);
    },
    addComment: async () => {
      const { rev } = await (await page.request.get(`/api/comments?key=${key}`)).json();
      await page.request.post("/api/comments", { data: { key, if_rev: rev, operations: [{ action: "create", start: 2, end: 11, text: "From an agent" }] } });
    },
  };
}

async function select(page: Page, text: string) {
  await page.locator(".prose").evaluate((root, wanted) => {
    const node = [...root.querySelectorAll("[data-source-start]")].map(n => n.firstChild).find(n => n?.nodeType === 3 && n.textContent!.includes(wanted))!;
    const at = node.textContent!.indexOf(wanted);
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + wanted.length);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  }, text);
  await expect(page.getByRole("button", { name: "Comment on selection" })).toBeVisible();
}

const microphones = (page: Page) => page.evaluate(() => (window as unknown as { testTracks: MediaStreamTrack[] }).testTracks.map(t => t.readyState));
const status = (page: Page) => page.locator(".voice-status");
async function hold(page: Page, ms = 700) {
  await page.keyboard.down("v");
  // A browser's first microphone open can take seconds.
  await expect(status(page)).toHaveAttribute("data-state", "recording", { timeout: 20_000 });
  await page.waitForTimeout(ms);
}

test("hold V → speak → release posts one comment on the exact selection, twice in a row", async ({ page }) => {
  const note = await openNote(page, [{ text: "Say which text." }, { text: "Second thought." }]);
  await select(page, "a little text");
  await hold(page);
  await page.keyboard.down("v"); // Key repeat while held.
  await expect(status(page)).toContainText("Listening");
  await page.screenshot({ animations: "disabled", path: "test-results/voice-recording.png" });
  await page.keyboard.up("v");
  await expect(page.getByRole("button", { name: "Comments (1 open)", exact: true })).toBeVisible();
  await expect(status(page)).toHaveCount(0);
  await expect(page.getByRole("dialog")).toBeHidden();

  await select(page, "Another");
  await hold(page);
  await page.keyboard.up("v");
  await expect(page.getByRole("button", { name: "Comments (2 open)", exact: true })).toBeVisible();

  expect(await microphones(page)).toEqual(["ended", "ended"]);
  const comments = await note.comments();
  expect(comments.map((c: { location: { text: string }; messages: { author: string; text: string }[] }) => [c.location.text, c.messages.map(m => [m.author, m.text])]).sort())
    .toEqual([["Another", [["You", "Second thought."]]], ["a little text", [["You", "Say which text."]]]]);
  const calls = await note.calls();
  expect(calls).toHaveLength(2);
  expect(calls[0]).toMatchObject({ mediaType: "audio/wav" });
  // 32,000 bytes a second: the whole hold arrived, decoded, at the right rate.
  expect(calls[0].bytes).toBeGreaterThan(16_000);
  expect(calls[0].bytes).toBeLessThan(96_000);
});

test("the range is fixed when V goes down, whatever the page does next", async ({ page }) => {
  const note = await openNote(page, [{ text: "Still here.", delay: 600 }]);
  await select(page, "a little text");
  await hold(page);
  await page.evaluate(() => { window.getSelection()!.removeAllRanges(); window.dispatchEvent(new Event("scroll")); });
  await page.keyboard.up("v");
  await expect(status(page)).toHaveAttribute("data-state", "transcribing");
  // A half-typed comment elsewhere survives the save.
  await select(page, "Another");
  await page.keyboard.press("c");
  await page.getByLabel("Comment as You").fill("Half typed");
  await expect.poll(async () => (await note.comments()).length).toBe(1);
  expect((await note.comments())[0].location.text).toBe("a little text");
  await expect(status(page)).toHaveCount(0);
  await expect(page.getByLabel("Comment as You")).toHaveValue("Half typed");
  await expect(page.getByRole("button", { name: "Send comment" })).toBeEnabled();
});

test("Escape cancels: nothing is sent and no comment appears", async ({ page }) => {
  const note = await openNote(page, [{ text: "Never" }]);
  await select(page, "a little text");
  await hold(page);
  await page.keyboard.press("Escape");
  await expect(status(page)).toHaveCount(0);
  await page.keyboard.up("v");
  await page.waitForTimeout(500);
  expect(await microphones(page)).toEqual(["ended"]);
  expect(await note.calls()).toEqual([]);
  expect(await note.comments()).toEqual([]);
});

test("Command ends the hold, since macOS then never reports V going up", async ({ page }) => {
  const note = await openNote(page, [{ text: "Never" }]);
  await select(page, "a little text");
  await hold(page);
  await page.keyboard.down("Meta");
  await expect(status(page)).toContainText("Recording stopped");
  expect(await microphones(page)).toEqual(["ended"]);
  await page.keyboard.up("Meta");
  await page.keyboard.up("v");
  expect(await note.calls()).toEqual([]);
});

test("the two-minute limit turns the microphone off and asks before posting", async ({ page }) => {
  await page.clock.install();
  const note = await openNote(page, [{ text: "A long ramble" }]);
  await select(page, "a little text");
  await hold(page);
  await page.clock.fastForward(120_000);
  await expect(page.getByLabel("Comment as You")).toHaveValue("A long ramble");
  // V is still down: its repeats don't type, but a fresh press does.
  await expect(page.getByLabel("Comment as You")).toBeFocused();
  await page.keyboard.down("v");
  await expect(page.getByLabel("Comment as You")).toHaveValue("A long ramble");
  await page.keyboard.up("v");
  await page.getByLabel("Comment as You").press("End");
  await page.keyboard.press("v");
  await expect(page.getByLabel("Comment as You")).toHaveValue("A long ramblev");
  expect(await microphones(page)).toEqual(["ended"]);
  expect(await note.comments()).toEqual([]);
});

test("leaving for the editor mid-transcription posts nothing and keeps the edit", async ({ page }) => {
  const note = await openNote(page, [{ text: "Too late", delay: 800 }]);
  await select(page, "a little text");
  await hold(page);
  await page.keyboard.up("v");
  await expect(status(page)).toHaveAttribute("data-state", "transcribing");
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByRole("textbox").first().fill("Typed in the editor");
  await page.waitForTimeout(1_500);
  await expect(page.getByRole("textbox").first()).toHaveValue("Typed in the editor");
  expect(await note.comments()).toEqual([]);
});

test("V does nothing without a selection, while typing, or with a modifier", async ({ page }) => {
  const note = await openNote(page, [{ text: "Never" }]);
  await page.keyboard.press("v", { delay: 400 });
  await expect(status(page)).toHaveCount(0);
  await select(page, "a little text");
  await page.keyboard.press("Control+v", { delay: 400 });
  await page.keyboard.press("Shift+V", { delay: 400 });
  await expect(status(page)).toHaveCount(0);
  await page.keyboard.press("c");
  await page.getByLabel("Comment as You").press("v", { delay: 400 });
  await expect(page.getByLabel("Comment as You")).toHaveValue("v");
  await expect(status(page)).toHaveCount(0);
  expect(await note.calls()).toEqual([]);
  expect(await note.comments()).toEqual([]);
});

test("an empty or failed transcript, a tap, or leaving the window posts nothing and says why", async ({ page }) => {
  const note = await openNote(page, [{ text: "" }, { status: 429 }]);
  await select(page, "a little text");
  for (const message of ["Didn't catch that", "Couldn't transcribe that"]) {
    await hold(page);
    await page.keyboard.up("v");
    await expect(page.getByRole("alert").filter({ hasText: message })).toBeVisible();
  }
  await page.keyboard.down("v");
  await expect(status(page)).toHaveAttribute("data-state", "recording");
  await page.keyboard.up("v");
  await expect(status(page)).toContainText("Hold V while you speak");
  // An error that lands during the next hold waits to be seen.
  await page.request.post(`${MOCK}/next`, { data: [{ status: 429, delay: 900 }] });
  await hold(page);
  await page.keyboard.up("v");
  await hold(page, 1_200);
  await page.keyboard.press("Escape");
  await page.keyboard.up("v");
  await expect(status(page)).toContainText("Couldn't transcribe that");
  await hold(page);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(status(page)).toContainText("Recording stopped");
  await page.keyboard.up("v");
  expect(await note.calls()).toHaveLength(1);
  expect(await note.comments()).toEqual([]);
});

test("a permission prompt that outlasts the hold keeps the selection for the next one", async ({ page }) => {
  await page.addInitScript(() => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    let asked = false;
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (!asked) { asked = true; await new Promise(resolve => window.addEventListener("test-allow", resolve, { once: true })); }
      return real(constraints);
    };
  });
  const note = await openNote(page, [{ text: "After permission" }]);
  await select(page, "a little text");
  await page.keyboard.down("v");
  await expect(status(page)).toHaveAttribute("data-state", "starting");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.keyboard.up("v");
  // While the prompt waits, other shortcuts still work.
  await page.keyboard.press("c");
  await expect(page.getByLabel("Comment as You")).toBeFocused();
  await page.keyboard.type("vivid");
  await expect(page.getByLabel("Comment as You")).toHaveValue("vivid");
  await page.keyboard.press("Escape");
  await select(page, "a little text");
  await page.evaluate(() => window.dispatchEvent(new Event("test-allow")));
  await expect(status(page)).toContainText("Microphone ready");
  await hold(page);
  await page.keyboard.up("v");
  await expect(page.getByRole("button", { name: "Comments (1 open)", exact: true })).toBeVisible();
  expect((await note.comments())[0].location.text).toBe("a little text");
});

test("a blocked microphone says so", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("no", "NotAllowedError"); };
  });
  await openNote(page, []);
  await select(page, "a little text");
  await page.keyboard.press("v");
  await expect(status(page)).toContainText("Microphone blocked");
});

test("when the note moved on, the transcript opens in the composer instead of vanishing", async ({ page }) => {
  const note = await openNote(page, [{ text: "Keep my words" }]);
  await select(page, "a little text");
  await hold(page);
  await note.addComment();
  await page.keyboard.up("v");
  await expect(page.getByLabel("Comment as You")).toHaveValue("Keep my words");
  await expect(page.locator(".comment-quote")).toHaveText("a little text");
  await expect(page.locator("dialog").getByRole("alert")).toContainText("Note or comments changed");
  expect(await note.comments()).toHaveLength(1);
});

test("words that can't be saved wait behind an open comment, then get the composer", async ({ page }) => {
  await page.route("**/api/comments*", route => route.request().method() === "POST"
    ? route.fulfill({ status: 500, json: { error: "Storage is down" } }) : route.fallback());
  const note = await openNote(page, [{ text: "Keep my words", delay: 800 }]);
  await select(page, "a little text");
  await hold(page);
  await page.keyboard.up("v");
  await select(page, "Another");
  await page.keyboard.press("c");
  await page.getByLabel("Comment as You").fill("Half typed");
  await expect.poll(async () => (await note.calls()).length).toBe(1);
  await page.waitForTimeout(1_200);
  await expect(page.getByLabel("Comment as You")).toHaveValue("Half typed");
  await page.locator("dialog").evaluate((sheet: HTMLDialogElement) => sheet.close());
  await expect(page.getByLabel("Comment as You")).toHaveValue("Keep my words");
  await expect(page.locator(".comment-quote")).toHaveText("a little text");
  await expect(page.locator("dialog").getByRole("alert")).toContainText("Storage is down");
  await expect(page.getByRole("button", { name: "Send comment" })).toBeEnabled();
});

test("words the note moved away from stay up through the next hold", async ({ page }) => {
  const note = await openNote(page, [{ text: "Keep my words", delay: 3_000 }, { status: 429 }]);
  await select(page, "a little text");
  await hold(page);
  await page.keyboard.up("v");
  await note.edit(content.replace("Try", "Now try"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByRole("button", { name: "Note updated · Refresh" }).click();
  await expect(status(page)).toContainText("wasn't placed: “Keep my words”");
  await select(page, "Another");
  await hold(page);
  await page.keyboard.up("v");
  await expect(status(page)).toContainText("wasn't placed: “Keep my words” Couldn't transcribe that");
  expect(await note.comments()).toEqual([]);
});

test("a retry that works leaves no old error behind", async ({ page }) => {
  await openNote(page, [{ text: "" }, { text: "Second try" }]);
  await select(page, "a little text");
  await hold(page);
  await page.keyboard.up("v");
  await expect(status(page)).toContainText("Didn't catch that");
  await hold(page);
  await page.keyboard.up("v");
  await expect(page.getByRole("button", { name: "Comments (1 open)", exact: true })).toBeVisible();
  await expect(status(page)).toHaveCount(0);
});

test("a second press after a lost keyup asks first, and holding it types nothing", async ({ page }) => {
  const note = await openNote(page, [{ text: "Was I heard?" }]);
  await select(page, "a little text");
  await hold(page);
  // Playwright calls any press of a held key a repeat, so the fresh one is synthetic.
  await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "v", code: "KeyV", bubbles: true, cancelable: true })));
  await expect(page.getByLabel("Comment as You")).toBeFocused();
  await expect(page.getByLabel("Comment as You")).toHaveValue("Was I heard?");
  await page.keyboard.down("v");
  await expect(page.getByLabel("Comment as You")).toHaveValue("Was I heard?");
  expect(await note.comments()).toEqual([]);
});

test("an image open for marking holds the save, so ink keeps its revision", async ({ page }) => {
  await page.route("https://images.example/screen.png", route => route.fulfill({ path: "public/samples/release-review.png" }));
  const note = await openNote(page, [{ text: "After the image", delay: 1_500 }], `${content}\n\n![Screen](https://images.example/screen.png)`);
  await select(page, "a little text");
  await hold(page);
  await page.keyboard.up("v");
  await page.locator(".note-image").first().click();
  await expect(page.locator(".image-review")).toBeVisible();
  await expect.poll(async () => (await note.calls()).length).toBe(1);
  await page.waitForTimeout(2_500);
  expect(await note.comments()).toEqual([]);
  await page.locator(".image-review").getByRole("button", { name: /close/i }).click();
  await expect.poll(async () => (await note.comments()).length).toBe(1);
});
