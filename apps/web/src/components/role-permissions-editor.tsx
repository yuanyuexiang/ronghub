import type { ApiSchemas } from "../lib/typed-api";

type Role = ApiSchemas["RoleProfileResponse"]["base_role"];
type Capability = { code: string; name: string };

const moduleLabels: Record<string, string> = {
  stations: "场站",
  applications: "接入申请",
  subsidy: "补贴",
  ratings: "星级评价",
  inspections: "巡检任务",
  hazards: "隐患督办",
  alerts: "预警中心",
  content: "公告与通知",
  companies: "企业档案",
  registrations: "企业注册",
  orders: "充电订单",
  statistics: "统计分析",
  audits: "操作日志",
  sync: "数据同步",
  accounts: "账号授权",
  roles: "角色管理",
};

const normalActions: Record<Role, readonly string[]> = {
  regulator: [
    "applications.review",
    "subsidy.review",
    "inspections.assign",
    "inspections.return",
    "inspections.close",
    "hazards.create",
    "hazards.materials",
    "hazards.close",
    "alerts.acknowledge",
    "content.create",
    "content.edit",
    "companies.write",
    "registrations.review",
  ],
  association: ["ratings.review"],
  operator: [
    "applications.create",
    "applications.edit",
    "applications.materials",
    "applications.submit",
    "applications.withdraw",
    "subsidy.create",
    "subsidy.edit",
    "subsidy.materials",
    "subsidy.submit",
    "subsidy.withdraw",
    "ratings.create",
    "ratings.edit",
    "ratings.materials",
    "ratings.submit",
    "ratings.withdraw",
    "inspections.materials",
    "inspections.reply",
    "hazards.materials",
    "hazards.reply",
    "companies.write",
    "content.reply",
  ],
};

const contentDraftAccess = "content.manage";
const needsContentDraftAccess = new Set([
  "content.create",
  "content.edit",
  "content.publish",
  "content.withdraw",
  "content.delete",
  "content.export",
]);

function moduleOf(code: string) {
  return code.split(".")[0];
}

export function RolePermissionsEditor({
  catalog,
  allowed,
  baseRole,
  permissions,
  onChange,
}: {
  catalog: readonly Capability[];
  allowed: readonly string[];
  baseRole: Role;
  permissions: readonly string[];
  onChange: (permissions: string[]) => void;
}) {
  const available = new Set(allowed);
  const selected = new Set(permissions);
  const modules = Object.entries(moduleLabels).flatMap(([key, label]) => {
    const read = key + ".read";
    if (!available.has(read) || !catalog.some((item) => item.code === read))
      return [];
    const actions = normalActions[baseRole].filter(
      (code) =>
        moduleOf(code) === key &&
        available.has(code) &&
        (!needsContentDraftAccess.has(code) ||
          available.has(contentDraftAccess)),
    );
    return [{ key, label, read, actions }];
  });
  const standard = new Set(
    modules.flatMap(({ read, actions }) => [read, ...actions]),
  );
  const individual = catalog.filter(
    ({ code }) => available.has(code) && !standard.has(code),
  );
  const selectedIndividualCount = individual.filter(({ code }) =>
    selected.has(code),
  ).length;

  function setLevel(read: string, actions: readonly string[], level: string) {
    const next = new Set(selected);
    if (level === "none") {
      for (const code of next) {
        if (moduleOf(code) === moduleOf(read)) next.delete(code);
      }
    } else {
      next.add(read);
      for (const code of actions) {
        if (level === "work") next.add(code);
        else next.delete(code);
      }
      if (
        level === "work" &&
        actions.some((code) => needsContentDraftAccess.has(code))
      ) {
        next.add(contentDraftAccess);
      }
    }
    onChange([...next]);
  }

  function setIndividual(code: string, checked: boolean) {
    const next = new Set(selected);
    if (checked) {
      next.add(code);
      if (needsContentDraftAccess.has(code)) next.add(contentDraftAccess);
    } else {
      next.delete(code);
    }
    onChange([...next]);
  }

  return (
    <section
      className="role-permissions"
      aria-labelledby="role-permissions-title"
    >
      <h3 id="role-permissions-title">功能选择</h3>
      <div className="table-wrap">
        <table className="fit-table role-permission-table">
          <thead>
            <tr>
              <th scope="col">业务模块</th>
              <th scope="col">权限</th>
            </tr>
          </thead>
          <tbody>
            {modules.map(({ key, label, read, actions }) => {
              const checked = actions.filter((code) => selected.has(code));
              const level = !selected.has(read)
                ? "none"
                : checked.length === 0
                  ? "read"
                  : checked.length === actions.length
                    ? "work"
                    : "custom";
              return (
                <tr key={key}>
                  <th scope="row">{label}</th>
                  <td>
                    {key === "stations" ? (
                      <span className="muted">查看（基础权限）</span>
                    ) : (
                      <select
                        aria-label={label + "权限"}
                        value={level}
                        onChange={(event) =>
                          setLevel(read, actions, event.target.value)
                        }
                      >
                        <option value="none">无权限</option>
                        <option value="read">查看</option>
                        {actions.length > 0 && (
                          <option value="work">办理</option>
                        )}
                        {level === "custom" && (
                          <option value="custom" disabled>
                            自定义
                          </option>
                        )}
                      </select>
                    )}
                    {level === "custom" && (
                      <p className="muted role-custom-permissions">
                        已授权：
                        {checked
                          .map(
                            (code) =>
                              catalog.find((item) => item.code === code)
                                ?.name ?? code,
                          )
                          .join("、")}
                      </p>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {individual.length > 0 && (
        <details className="role-individual-permissions">
          <summary>
            单独授权
            {selectedIndividualCount > 0 &&
              `（已选 ${selectedIndividualCount} 项）`}
          </summary>
          <p className="muted">
            先给对应模块开通查看权限，再选择需要单独授予的操作。
          </p>
          <div className="role-individual-options">
            {individual.map(({ code, name }) => {
              const module = moduleOf(code);
              const requiresRead = module !== "accounts" && module !== "roles";
              const isMissingPrerequisite =
                (requiresRead && !selected.has(module + ".read")) ||
                (needsContentDraftAccess.has(code) &&
                  !available.has(contentDraftAccess));
              const draftAccessInUse =
                code === contentDraftAccess &&
                [...needsContentDraftAccess].some((dependent) =>
                  selected.has(dependent),
                );
              return (
                <label key={code}>
                  <input
                    type="checkbox"
                    checked={selected.has(code)}
                    disabled={
                      (isMissingPrerequisite && !selected.has(code)) ||
                      draftAccessInUse
                    }
                    onChange={(event) =>
                      setIndividual(code, event.target.checked)
                    }
                  />
                  {name}
                </label>
              );
            })}
          </div>
        </details>
      )}
    </section>
  );
}
