/** Keep only the workspace destination across public authentication pages. */
export function loginQuery(params: Pick<URLSearchParams, "get">): string {
  const query = new URLSearchParams();
  for (const key of ["module", "view", "alert"]) {
    const value = params.get(key);
    if (value) query.set(key, value);
  }
  if (params.get("service") === "publications") {
    query.set("service", "publications");
  }
  return query.size ? `?${query}` : "";
}
