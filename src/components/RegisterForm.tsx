"use client";

import Link from "next/link";
import { useFormState, useFormStatus } from "react-dom";
import { registerCompany, enterDemo, type ActionState } from "@/app/actions/auth";
import { APP_NAME } from "@/lib/brand";

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <button className="btn" type="submit" disabled={pending}>
      {pending ? "Creating…" : "Create account"}
    </button>
  );
}

export function RegisterForm({ demo = false }: { demo?: boolean }) {
  const [state, action] = useFormState<ActionState, FormData>(registerCompany, undefined);

  return (
    <>
      <div className="auth-heading">
        <h1>Create your account</h1>
        <p>One BA, one workspace. You own it.</p>
      </div>

      <div className="auth-card">
        <form action={action}>
          <input type="hidden" name="accountType" value="ba" />

          <label htmlFor="name">Your name</label>
          <input id="name" name="name" placeholder="Ada Lovelace" autoComplete="name" required />

          <label htmlFor="email">Email</label>
          <input
            id="email"
            name="email"
            type="email"
            placeholder="you@work.com"
            autoComplete="email"
            required
          />

          <label htmlFor="password">Password</label>
          <input
            id="password"
            name="password"
            type="password"
            placeholder="At least 10 characters"
            autoComplete="new-password"
            minLength={10}
            required
          />

          {state?.error && <div className="error" style={{ marginTop: 14 }}>{state.error}</div>}
          <SubmitButton />
        </form>

        {demo && (
          <>
            <div className="auth-divider">
              <span>just looking?</span>
            </div>

            <form action={enterDemo}>
              <button className="btn auth-demo" type="submit">
                Open the demo instead
              </button>
            </form>
          </>
        )}
      </div>

      <p className="auth-switch">
        Already have an account? <Link href="/login">Sign in</Link>
      </p>
    </>
  );
}

export function AuthBrand() {
  return (
    <Link href="/" className="brand auth-brand" aria-label={`${APP_NAME} home`}>
      {APP_NAME}
    </Link>
  );
}
