import { redirect } from "next/navigation";

/**
 * Idea Engine folded into the one Ideas inbox: its items are sources there,
 * "Add a link" lives on Ideas and its feed settings live in the Sources panel.
 */
export default function EngineRedirect() {
  redirect("/ideas");
}
