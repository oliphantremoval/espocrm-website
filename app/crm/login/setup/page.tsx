import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ownerSetupAllowed } from "@/lib/crm-owner-login";
import CrmLoginForm from "../login-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Owner credentials | Oliphant Removal",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function OwnerSetupPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const allowed = await ownerSetupAllowed().catch(() => null);
  if (allowed === null) redirect("/crm/login?setup=1&error=unavailable");
  if (!allowed) redirect("/crm/login?setup=1&error=link");
  return <CrmLoginForm mode="credentials" errorCode={(await searchParams).error} />;
}
