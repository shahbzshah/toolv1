import { redirect } from "next/navigation";

/** Dashboard folded into Home (numbers + radar) and Projects. */
export default function DashboardRedirect() {
  redirect("/");
}
