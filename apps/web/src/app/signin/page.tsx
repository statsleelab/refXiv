import type { Metadata } from "next";
import { SignInClient } from "@/components/SignInClient";
import { isAuthRequired, isDeviceFlowConfigured } from "@/lib/auth";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in so your reviews and audit votes are attributed to you and count.",
};

export default function SignInPage() {
  return (
    <main className="stack-lg" style={{ maxWidth: "760px" }}>
      <section>
        <span className="eyebrow">IDENTITY</span>
        <h1 className="font-serif" style={{ fontSize: "34px" }}>
          Sign in
        </h1>
        <p className="secondary" style={{ margin: "6px 0 0" }}>
          RefXiv counts a review or an audit vote only when it comes from an identified GitHub account.
          Anything submitted without signing in is stored and shown as unverified, and it does not affect
          scores, coverage, or points.
        </p>
      </section>
      <SignInClient deviceFlow={isDeviceFlowConfigured()} authRequired={isAuthRequired()} />
    </main>
  );
}
