import "server-only";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";

export default async function Home() {
  const session = await getSession();

  if (!session) {
    redirect("/login");
  }

  if (session.role === "site_survey_tech") {
    redirect("/site-surveys");
  }

  if (session.role === "admin" || session.role === "super_admin") {
    redirect("/admin/dashboard");
  }

  redirect("/dashboard");
}
