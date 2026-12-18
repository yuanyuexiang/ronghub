import baseline from "./canvas-navigation.json";

// Keep the customer canvas intact. The two staff roles exchanged rating duties.
export function ratingNavigation(role: keyof typeof baseline) {
  const expected = structuredClone(baseline[role]);
  if (role !== "operator") {
    const original = baseline[role === "association" ? "regulator" : "association"];
    const ratings = original.find(({ label }) => label === "星级评价管理")!;
    expected.find(({ label }) => label === "星级评价管理")!.children = structuredClone(ratings.children);
  }
  return expected;
}
