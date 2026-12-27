import Link from "next/link";
import { cookies } from "next/headers";
import { OwnerPageClient } from "../components/OwnerPageClient";
import { isOwner } from "../lib/access";
import { ownerKey } from "../lib/ownerKeys";
import { redis } from "../lib/redis";

export default async function OwnerSetup() {
  const owner = await isOwner(await cookies());
  const hasPassword = owner ? (await redis.exists(ownerKey("password"))) === 1 : false;
  return <main className="note-shell flex flex-col gap-6">
    <Link href="/" className="text-sm text-muted">Marker</Link>
    <h1 className="page-title">{owner ? "Signed in" : "Owner sign-in"}</h1>
    <OwnerPageClient owner={owner} hasPassword={hasPassword} />
  </main>;
}
