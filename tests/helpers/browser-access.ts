import { OWNER_COOKIE } from "../../app/lib/ownerKeys";
import { ownerValue } from "./access";

export const browserOrigin = "https://127.0.0.1:17382";
export const ownerState = {
  cookies: [{
    name: OWNER_COOKIE, value: ownerValue, domain: "127.0.0.1", path: "/",
    secure: true, httpOnly: true, expires: -1, sameSite: "Lax" as const,
  }],
  origins: [],
};
