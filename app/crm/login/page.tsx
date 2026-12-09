import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ownerAuthConfig } from "@/lib/crm-auth";
import { currentCrmActor, teamMailConfig } from "@/lib/crm-team-auth";
import CrmLoginForm from "./login-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "CRM sign-in | Oliphant Removal",
  robots: { index: false, follow: false },
};

type LoginQuery = { error?: string; sent?: string; setup?: string; email?: string };

export default async function CrmLoginPage({ searchParams }: { searchParams: Promise<LoginQuery> }) {
  const config = ownerAuthConfig();
  if (!config) return <CrmLoginForm mode="locked" />;
  const query = await searchParams;
  const setup = config.mode === "email" && query.setup === "1";
  if (!setup && await currentCrmActor().catch(() => null)) redirect("/crm");

  const emailEnabled = config.mode === "email" || Boolean(teamMailConfig());
  const email = emailEnabled && (query.email === "1" || query.sent === "1"
    || query.error === "link" || query.error === "email");
  return (
    <CrmLoginForm
      mode={setup ? "setup" : email ? "email" : config.mode === "email" ? "owner" : "legacy"}
      emailEnabled={emailEnabled}
      errorCode={query.error}
      emailSent={query.sent === "1"}
    />
  );
}
