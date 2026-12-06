"use client";
import { FilePicker } from "./ui/file-picker";
export const ratingMaterialCategories = {
  inspection_report: "第三方检测报告",
  site_plan: "站点平面图",
  service_record: "服务记录",
  safety_record: "安全管理记录",
  field_record: "现场记录",
};
export function RatingIntakeMaterials({
  files,
  onChange,
  disabled,
  onError,
}: {
  files: Record<string, File>;
  onChange: (files: Record<string, File>) => void;
  disabled: boolean;
  onError: (message: string) => void;
}) {
  return (
    <section className="rating-intake-materials" aria-label="申报材料填报清单">
      <h3>
        申报材料
        <small>
          （支持文件格式：rar、zip、jpg、png，全部文件和单个文件大小都不得超过20M，多文件请使用压缩包上传）
        </small>
      </h3>
      <div className="rating-material-rows">
        {Object.entries(ratingMaterialCategories).map(([category, label]) => (
          <div className="rating-material-card" key={category}>
            <span className="rating-material-name">{label}</span>
            <FilePicker
              selection={files[category] ? [files[category]] : []}
              aria-label={`填报-${category}`}
              disabled={disabled}
              type="file"
              accept=".zip,.rar,.jpg,.jpeg,.png"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                const next = { ...files, [category]: file };
                if (
                  !/\.(zip|rar|jpg|jpeg|png)$/i.test(file.name) ||
                  file.size === 0 ||
                  Object.values(next).reduce((n, f) => n + f.size, 0) > 20 * 1024 * 1024
                ) {
                  onError("请选择非空的 RAR、ZIP、JPG 或 PNG 文件，全部材料总量不得超过20MiB。");
                  e.target.value = "";
                  return;
                }
                onError("");
                onChange(next);
              }}
            />
            {files[category] ? (
              <span className="rating-material-state">
                <span className="green">已选择，待保存</span>
                <small>{Math.ceil(files[category].size / 1024)}KB</small>
                <button
                  type="button"
                  aria-label="移除选择"
                  title="移除选择"
                  disabled={disabled}
                  onClick={() => {
                    const next = { ...files };
                    delete next[category];
                    onChange(next);
                  }}
                >
                  ×
                </button>
              </span>
            ) : (
              <span className="rating-material-state muted">未选择</span>
            )}
          </div>
        ))}
      </div>
      <small className="muted">保存草稿后可在同一份申报继续补充；提交后保留冻结版本。五类材料的正式必填要求待确认。</small>
    </section>
  );
}
