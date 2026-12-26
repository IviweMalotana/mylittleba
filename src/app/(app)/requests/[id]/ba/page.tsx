import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/** BA outputs live in the request Outputs dialog; this old index redirects there. */
export default async function BaWorkspaceIndex(props: {
  params: Promise<{ id: string }>;
}) {
  const params = await props.params;
  redirect(`/requests/${params.id}`);
}
