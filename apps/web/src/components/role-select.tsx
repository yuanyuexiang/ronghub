import type { ApiSchemas } from "../lib/typed-api";

export const roleNames = {
  regulator: "监管",
  association: "协会",
  operator: "运营商",
};
type BaseRole = ApiSchemas["RoleProfileResponse"]["base_role"];
type RoleOption = {
  id: number;
  name: string;
  base_role?: BaseRole;
  version?: number;
};

export function RoleSelect({
  label,
  options,
  value,
  onChange,
  emptyLabel = "请选择角色",
  disabled,
  required,
  errorId,
  groupByType,
  versioned,
  children,
}: {
  label: string;
  options: readonly RoleOption[];
  value: string;
  onChange: (value: string) => void;
  emptyLabel?: string;
  disabled?: boolean;
  required?: boolean;
  errorId?: string;
  groupByType?: boolean;
  versioned?: boolean;
  children?: React.ReactNode;
}) {
  const option = (role: RoleOption) => {
    const key = versioned ? `${role.id}:${role.version}` : String(role.id);
    return (
      <option key={key} value={key}>
        {role.name}
      </option>
    );
  };
  return (
    <select
      aria-label={label}
      aria-invalid={errorId ? true : undefined}
      aria-describedby={errorId}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      disabled={disabled}
      required={required}
    >
      <option value="">{emptyLabel}</option>
      {children}
      {groupByType
        ? Object.entries(roleNames).map(([base, name]) => {
            const roles = options.filter((role) => role.base_role === base);
            return (
              roles.length > 0 && (
                <optgroup key={base} label={name + "端"}>
                  {roles.map(option)}
                </optgroup>
              )
            );
          })
        : options.map(option)}
    </select>
  );
}
