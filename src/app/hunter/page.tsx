import { redirect } from "next/navigation";

/**
 * Hunter folded into the one Ideas inbox — old links land on the Play Store
 * chip. (The app detail page at /hunter/opportunities/<id> still works.)
 */
export default function HunterRedirect() {
  redirect("/ideas?source=playstore");
}
