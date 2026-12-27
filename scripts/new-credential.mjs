/** Generate one setup code or agent token locally, without printing either value. */
import { createHash, randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

const [kind, directory, name, ...scopes] = process.argv.slice(2);
const valid = ["content", "comments", "meta", "assets", "drafts", "expiry"];
if (!directory || !isAbsolute(directory) || !(
  (kind === "owner" && !name) ||
  (kind === "agent" && /^[a-z0-9-]{1,64}$/.test(name ?? "") && scopes.length && scopes.every(scope => valid.includes(scope)))
)) {
  throw Error("Usage: node scripts/new-credential.mjs owner /absolute/new-dir OR agent /absolute/new-dir name scope ...");
}
await mkdir(directory, { mode: 0o700 });
const secret = randomBytes(32).toString("base64url");
const sha256 = createHash("sha256").update(secret).digest("hex");
const verifier = kind === "agent" ? JSON.stringify([{ name, sha256, scopes }]) : sha256;
const options = { mode: 0o600, flag: "wx" };
await writeFile(join(directory, kind === "agent" ? "token" : "code"), secret, options);
await writeFile(join(directory, "verifier"), verifier, options);
