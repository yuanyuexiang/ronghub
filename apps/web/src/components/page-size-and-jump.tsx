export function PageSizeAndJump({
  page,
  pageSize,
  total,
  busy,
  onPageChange,
  onPageSizeChange,
}: {
  page: number;
  pageSize: number;
  total: number;
  busy: boolean;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
}) {
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  return (
    <>
      <label className="page-size-control">
        每页条数
        <select
          aria-label="每页条数"
          value={pageSize}
          disabled={busy}
          onChange={(event) => onPageSizeChange(Number(event.target.value))}
        >
          {[10, 40, 100].map((size) => (
            <option key={size} value={size}>
              {size} 条/页
            </option>
          ))}
        </select>
      </label>
      <form
        className="action-row page-jump-control"
        onSubmit={(event) => {
          event.preventDefault();
          const target = Number(new FormData(event.currentTarget).get("page"));
          if (
            !busy &&
            Number.isInteger(target) &&
            target >= 1 &&
            target <= lastPage
          )
            onPageChange(target);
        }}
      >
        <label>
          跳转页码
          <input
            key={page}
            name="page"
            type="number"
            required
            min={1}
            max={lastPage}
            defaultValue={page}
          />
        </label>
        <button className="outline" disabled={busy}>
          前往
        </button>
      </form>
    </>
  );
}
