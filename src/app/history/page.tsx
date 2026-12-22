import { redirect } from "next/navigation";

/** History was renamed Projects — keep old links working. */
export default function HistoryRedirect() {
  redirect("/projects");
}
