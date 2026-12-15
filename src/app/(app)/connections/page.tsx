import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/** Connections now live on the single Settings hub. */
export default function ConnectionsPage() {
  redirect("/settings");
}
