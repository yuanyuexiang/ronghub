// Prototype HfCrDIMuhD: the licence and other qualifications are uploaded separately.
export const registrationMaterialSlots = [
  { kind: "business_license", label: "营业执照" },
  { kind: "other", label: "其他补充资质材料" },
] as const;

export function registrationMaterialLabel(kind: string | null | undefined) {
  // Materials uploaded before the two slots existed carry no kind.
  return (
    registrationMaterialSlots.find((slot) => slot.kind === kind)?.label ??
    "资质材料"
  );
}
