import { useState } from "react";
import { ChevronRight, FileText, Folder, Search } from "lucide-react";
import type { ApiSchemas } from "../lib/typed-api";
import {
  auxiliaryNavigation,
  workspaceMenu,
  workspaceMenuPermissions,
  workspaceNavigation,
  type NavigationItem,
} from "./workspace-navigation";

type Role = ApiSchemas["RoleProfileResponse"]["base_role"];
type Capability = { code: string; name: string };

type MenuPermission = { code: string; requires: string[] };
type PermissionNode = {
  id: string;
  label: string;
  children?: PermissionNode[];
  permission?: MenuPermission;
};

const stationRead = "stations.read";
const contentManage = "content.manage";
const contentActions = new Set([
  "content.create",
  "content.edit",
  "content.publish",
  "content.withdraw",
  "content.delete",
  "content.export",
]);
const modulesRequiringRead = new Set([
  "subsidy",
  "applications",
  "ratings",
  "inspections",
  "hazards",
  "alerts",
  "content",
]);

function prerequisites(code: string): string[] {
  const [module, action] = code.split(".");
  const requires = [];
  if (
    action !== "read" &&
    (modulesRequiringRead.has(module) ||
      ["write", "reply", "status", "export", "review"].includes(action))
  ) {
    requires.push(module + ".read");
  }
  if (contentActions.has(code)) requires.push(contentManage);
  return requires;
}

function menuPermission(
  { tab, view }: NavigationItem,
  role: Role,
): MenuPermission | undefined {
  const read = workspaceMenuPermissions[tab];
  if (tab === "权限与账号") {
    return {
      code: view === "roles" ? "roles.manage" : "accounts.manage",
      requires: [],
    };
  }
  if (tab === "公告与通知" && view === "protocol") {
    return { code: contentManage, requires: ["content.read"] };
  }
  if (tab === "人员账号申请") return { code: "accounts.manage", requires: [] };
  if (tab === "接口接入") return { code: "applications.read", requires: [] };
  if (tab === "操作日志") return { code: "audits.read", requires: [] };
  if (tab === "工作台" || tab === "场站台账")
    return { code: stationRead, requires: [] };
  if (view === "create" && tab === "星级申报") {
    return { code: "ratings.create", requires: ["ratings.read"] };
  }
  if (view === "statistics.analysis") {
    return {
      code: "orders.read",
      requires: ["statistics.read", "subsidy.read"],
    };
  }
  // For the combined report, dropping the order grant removes the report.
  if (tab === "统计分析" && view === "combined") {
    return {
      code: "orders.read",
      requires:
        role === "regulator"
          ? ["statistics.read", "subsidy.read"]
          : ["statistics.read"],
    };
  }
  if (view === "data") {
    return {
      code: "statistics.read",
      requires: [read, stationRead].filter(Boolean),
    };
  }
  return read ? { code: read, requires: [] } : undefined;
}

function treeNode(
  item: NavigationItem,
  parent: string,
  role: Role,
): PermissionNode {
  const id = parent + "/" + item.label;
  return item.children?.length
    ? {
        id,
        label: item.label,
        children: item.children.map((child) => treeNode(child, id, role)),
      }
    : { id, label: item.label, permission: menuPermission(item, role) };
}

function leaves(nodes: PermissionNode[]): MenuPermission[] {
  return nodes.flatMap((node) =>
    node.children
      ? leaves(node.children)
      : node.permission
        ? [node.permission]
        : [],
  );
}

function filterTree(nodes: PermissionNode[], query: string): PermissionNode[] {
  return nodes.flatMap((node) => {
    if (node.label.toLowerCase().includes(query)) return [node];
    const children = node.children && filterTree(node.children, query);
    return children?.length ? [{ ...node, children }] : [];
  });
}

export function RolePermissionsEditor({
  catalog,
  allowed,
  baseRole,
  permissions,
  onChange,
  disabled,
}: {
  catalog: readonly Capability[];
  allowed: readonly string[];
  baseRole: Role;
  permissions: readonly string[];
  onChange: (permissions: string[]) => void;
  disabled: boolean;
}) {
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const selected = new Set(permissions);
  const available = new Set(allowed);
  const menu = workspaceMenu(baseRole, allowed, true);
  const primary = workspaceNavigation(menu, baseRole, allowed).map((group) =>
    group.entry
      ? treeNode(group.entry, "sidebar", baseRole)
      : {
          id: group.label,
          label: group.label,
          children: group.items.map((item) =>
            treeNode(item, group.label, baseRole),
          ),
        },
  );
  const extraNodes = auxiliaryNavigation(menu, baseRole, allowed)
    .filter((item) => item.tab !== "账号安全")
    .map((item) => treeNode(item, "more", baseRole))
    .filter((node) => node.permission);
  const nodes = extraNodes.length
    ? [...primary, { id: "more", label: "更多功能", children: extraNodes }]
    : primary;
  const sidebarGrants = leaves(primary);
  const allLeaves = [
    ...sidebarGrants,
    ...[...new Set(sidebarGrants.flatMap(({ requires }) => requires))].map(
      (code) => ({ code, requires: [] }),
    ),
  ];
  const menuCodes = new Set(leaves(nodes).map(({ code }) => code));
  const actions = catalog.filter(
    ({ code }) => available.has(code) && !menuCodes.has(code),
  );
  const keyword = query.trim().toLowerCase();

  function toggle(grants: MenuPermission[], checked: boolean) {
    const next = new Set(selected);
    for (const { code, requires } of grants) {
      if (code === stationRead) continue;
      if (checked) {
        for (const required of [...requires, ...prerequisites(code), code]) {
          next.add(required);
        }
      } else {
        next.delete(code);
      }
    }
    // Remove operations that no longer have their required read or draft access.
    if (!checked) {
      for (const code of next) {
        if (prerequisites(code).some((required) => !next.has(required))) {
          next.delete(code);
        }
      }
    }
    onChange([...next]);
  }

  function isChecked({ code, requires }: MenuPermission) {
    return (
      selected.has(code) && requires.every((required) => selected.has(required))
    );
  }

  function checkbox(
    label: string,
    grants: MenuPermission[],
    key?: string,
    Icon?: typeof Folder,
  ) {
    const editable = grants.filter(
      ({ code, requires }) =>
        code !== stationRead &&
        [code, ...requires, ...prerequisites(code)].every((required) =>
          available.has(required),
        ),
    );
    const relevant = editable.length ? editable : grants;
    const count = relevant.filter(isChecked).length;
    const checked = count > 0 && count === relevant.length;
    return (
      <label key={key}>
        <input
          type="checkbox"
          checked={checked}
          ref={(element) => {
            if (element) element.indeterminate = count > 0 && !checked;
          }}
          disabled={disabled || !editable.length}
          onChange={(event) => toggle(editable, event.target.checked)}
        />
        {Icon && <Icon size={16} aria-hidden="true" />}
        <span>{label}</span>
      </label>
    );
  }

  function renderNodes(items: PermissionNode[], scope: PermissionNode[]) {
    return (
      <ul className="role-menu-nodes">
        {items.map((node) => {
          const original = scope.find(({ id }) => id === node.id) ?? node;
          const open = expanded.has(node.id) || Boolean(keyword);
          return (
            <li key={node.id}>
              <div className="role-menu-row">
                {node.children ? (
                  <button
                    type="button"
                    className="role-menu-toggle"
                    aria-label={(open ? "收起" : "展开") + node.label}
                    aria-expanded={open}
                    disabled={Boolean(keyword)}
                    onClick={() => {
                      setExpanded((current) => {
                        const next = new Set(current);
                        if (next.has(node.id)) next.delete(node.id);
                        else next.add(node.id);
                        return next;
                      });
                    }}
                  >
                    <ChevronRight size={15} aria-hidden="true" />
                  </button>
                ) : (
                  <span className="role-menu-spacer" />
                )}
                {checkbox(
                  node.label,
                  leaves([original]),
                  undefined,
                  node.children ? Folder : FileText,
                )}
              </div>
              {node.children &&
                open &&
                renderNodes(node.children, original.children ?? [])}
            </li>
          );
        })}
      </ul>
    );
  }

  const visible = keyword ? filterTree(nodes, keyword) : nodes;
  return (
    <section
      className="role-permissions"
      aria-labelledby="role-permissions-title"
    >
      <h3 id="role-permissions-title">功能选择</h3>
      <div className="role-menu-tree">
        <div className="role-menu-toolbar">
          {checkbox("全选侧边栏", allLeaves)}
          <label className="role-menu-search">
            <Search size={16} aria-hidden="true" />
            <input
              type="search"
              aria-label="搜索菜单"
              placeholder="搜索菜单"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.preventDefault();
              }}
            />
          </label>
        </div>
        <div className="role-menu-scroll">
          {visible.length ? (
            renderNodes(visible, nodes)
          ) : (
            <p className="role-menu-empty">没有匹配的菜单</p>
          )}
        </div>
      </div>
      <p className="muted">共用查看权限的菜单会同步勾选。</p>
      {actions.length > 0 && (
        <details className="role-individual-permissions">
          <summary>办理、导出等权限</summary>
          <div className="role-individual-options">
            {actions.map(({ code, name }) =>
              checkbox(name, [{ code, requires: prerequisites(code) }], code),
            )}
          </div>
        </details>
      )}
    </section>
  );
}
