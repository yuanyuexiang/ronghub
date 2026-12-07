"use client";
import { useEffect, useId, useState } from "react";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
export function StaffRolePicker({
  baseRole,
  value,
  onChange,
  disabled,
  compact = false,
}: {
  baseRole: "regulator" | "association";
  value: ApiSchemas["StaffRoleOption"] | null;
  onChange: (value: ApiSchemas["StaffRoleOption"]) => void;
  disabled: boolean;
  compact?: boolean;
}) {
  const groupName = useId();
  const [draft, setDraft] = useState(""),
    [query, setQuery] = useState({ q: "", page: 1 });
  const [data, setData] = useState<ApiSchemas["StaffRoleOptions"] | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    typedApi
      .GET("/api/v1/staff-applications/role-options", {
        params: { query: { base_role: baseRole, ...query } },
        cache: "no-store",
        signal: controller.signal,
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "角色选项读取失败"));
        const last = Math.max(1, Math.ceil(data.total / data.page_size));
        if (query.page > last) {
          setQuery({ ...query, page: last });
          return;
        }
        setData(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [baseRole, query]);

  function search() {
    setQuery({ q: draft.trim(), page: 1 });
  }

  const noRoles = !loading && !error && data?.total === 0 && !query.q;
  const hasPages = Boolean(data && data.total > data.page_size);
  const showSearch = !compact || Boolean(query.q) || hasPages;
  const selected =
    value &&
    !data?.items.some(
      (row) => row.id === value.id && row.version === value.version,
    )
      ? value
      : null;
  const roleKey = (role: ApiSchemas["StaffRoleOption"]) =>
    `${role.id}:${role.version}`;
  return (
    <fieldset className="wide-field staff-role-picker" disabled={disabled}>
      <legend>绑定角色</legend>
      {showSearch && (
        <div className="staff-role-search">
          <input
            aria-label="申请审核查找角色"
            placeholder="输入角色名称"
            value={draft}
            maxLength={100}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                search();
              }
            }}
          />
          <button
            className="outline"
            type="button"
            aria-label="筛选申请审核角色"
            disabled={loading}
            onClick={search}
          >
            <Search size={16} aria-hidden="true" />
            查询
          </button>
        </div>
      )}
      {error ? (
        <div className="staff-role-feedback">
          <p role="alert" className="error">
            {error}
          </p>
          <button
            type="button"
            className="outline"
            onClick={() => setQuery({ ...query })}
          >
            重试
          </button>
        </div>
      ) : loading ? (
        <p className="staff-role-feedback muted" role="status">
          正在读取角色…
        </p>
      ) : noRoles ? (
        <div className="staff-role-feedback">
          <p role="status">
            当前申请身份暂无可分配的角色。请在「角色管理」配置后重新读取。
          </p>
          <button
            type="button"
            className="outline"
            onClick={() => setQuery({ ...query })}
          >
            重新读取
          </button>
        </div>
      ) : data?.total === 0 ? (
        <p className="staff-role-feedback muted" role="status">
          没有匹配的角色，请调整查询条件。
        </p>
      ) : compact ? (
        <select
          aria-label="绑定角色"
          value={value ? roleKey(value) : ""}
          onChange={(event) => {
            const role = data?.items.find(
              (item) => roleKey(item) === event.target.value,
            );
            if (role) onChange(role);
          }}
        >
          <option value="" disabled>
            请选择角色
          </option>
          {selected && (
            <option value={roleKey(selected)} disabled>
              {selected.name}（已选）
            </option>
          )}
          {data?.items.map((row) => (
            <option key={roleKey(row)} value={roleKey(row)}>
              {row.name}
            </option>
          ))}
        </select>
      ) : (
        <div className="staff-role-options">
          {data?.items.map((row) => (
            <label key={row.id}>
              <input
                type="radio"
                name={groupName}
                aria-label={`分配申请角色：${row.name}`}
                checked={value?.id === row.id && value?.version === row.version}
                onChange={() => onChange(row)}
              />
              <span>{row.name}</span>
              <small className="muted">
                V{row.version} · {row.permissions.length} 项权限
              </small>
            </label>
          ))}
        </div>
      )}
      {!loading && !error && data && hasPages && (
        <div className="staff-role-pagination" aria-label="角色分页">
          <span>
            第 {data.page} 页 · 共 {data.total} 个角色
          </span>
          <button
            type="button"
            className="outline"
            aria-label="上一页审核角色"
            disabled={query.page <= 1}
            onClick={() => setQuery({ ...query, page: query.page - 1 })}
          >
            <ChevronLeft size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="outline"
            aria-label="下一页审核角色"
            disabled={query.page * data.page_size >= data.total}
            onClick={() => setQuery({ ...query, page: query.page + 1 })}
          >
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        </div>
      )}
      {selected && (!compact || data?.total === 0 || error || loading) && (
        <p className="muted staff-role-selection">
          已选 {selected.name}（V{selected.version}）
        </p>
      )}
    </fieldset>
  );
}
