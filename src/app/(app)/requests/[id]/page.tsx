import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function RequestDetail(props: {
  params: Promise<{ id: string }>;
}) {
  const params = await props.params;
  redirect(`/dashboard?feature=${params.id}`);
}
