import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default function NewRequestPage() {
  redirect("/dashboard?new=1");
}
