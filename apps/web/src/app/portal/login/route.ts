import { redirect } from "next/navigation";
import { loginQuery } from "../../../lib/login-query";

/** Existing bookmarks lead straight to the shared sign-in form. */
export function GET(request: Request) {
  redirect(`/${loginQuery(new URL(request.url).searchParams)}`);
}
