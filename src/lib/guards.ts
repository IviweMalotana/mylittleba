import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getCurrentUser, type CurrentUser } from "./auth";

export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) {
    const names = (await cookies()).getAll().map((cookie) => cookie.name).join("|");
    redirect(`/login?missing=${encodeURIComponent(names || "none")}`);
  }
  return user;
}
