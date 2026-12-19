import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/** The feature list lives in the Workspace sidebar now. */
export default function RequestsPage() {
  redirect("/dashboard");
}
