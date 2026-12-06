/** A value the source has not provided: an em dash with the reason as a tooltip (MASTER 5.8). */
export function Missing({ reason }: { reason?: string }) {
  return (
    <span className="missing-value" title={reason} aria-label={reason ? `无数据：${reason}` : "无数据"}>
      —
    </span>
  );
}
