"use client";

import { deleteRequest } from "@/app/actions/requests";

/**
 * Delete control for a request in the workspace sidebar. Destructive actions
 * ask for confirmation first; the server action still re-checks ownership and
 * role so a stale page cannot bypass the guard.
 */
export function DeleteRequestButton({
  requestId,
  next,
  title,
  className,
  ariaLabel,
}: {
  requestId: string;
  next: string;
  title: string;
  className: string;
  ariaLabel: string;
}) {
  return (
    <form
      action={deleteRequest}
      className="ws-side-delete-form"
      onSubmit={(event) => {
        if (
          !window.confirm(
            `Delete "${title}"? This removes its generated stories, tests and proposed changes. This cannot be undone.`
          )
        ) {
          event.preventDefault();
        }
      }}
    >
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="next" value={next} />
      <button type="submit" className={className} aria-label={ariaLabel} title="Delete request">
        ×
      </button>
    </form>
  );
}
