import Link from "next/link";
import { cookies } from "next/headers";
import { OwnerControl } from "../components/OwnerControl";
import { isOwner } from "../lib/access";

export default async function OwnerSetup() {
  const owner = await isOwner(await cookies());
  return <main className="note-shell flex flex-col gap-6">
    <Link href="/" className="text-sm text-muted">Marker</Link>
    <h1 className="page-title">{owner ? "Signed in" : "Set up your passkey"}</h1>
    {!owner && <p className="text-muted">Enter your one-time setup code, then save your passkey where you can use it on your other devices.</p>}
    <OwnerControl owner={owner} enroll={!owner} />
  </main>;
}
