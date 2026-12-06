"use client";
import { useRecordFocus } from "./use-record-focus";
import { useEffect, useState } from "react";
import { FileText, Download, ChevronRight } from "lucide-react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { RichContent } from "./rich-document";
import { useCapability } from "./permissions";
import { usePageRefresh } from "./page-refresh";

function clock(value: string) {
  return new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" });
}
export function ProtocolPanel({ onManage }: { onManage: () => void }) {
  const canManage = useCapability("content.manage");
  const [draft, setDraft] = useState(""),
    [q, setQ] = useState(""),
    [page, setPage] = useState(1);
  const [list, setList] = useState<ApiSchemas["ProtocolPage"] | null>(null),
    [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  const [selected, setSelected] = useState<number | null>(null),
    [revision, setRevision] = useState(0);
  const [detail, setDetail] = useState<ApiSchemas["ProtocolDetail"] | null>(
      null,
    ),
    [detailLoading, setDetailLoading] = useState(false),
    [detailError, setDetailError] = useState("");
  const workspaceRef = useRecordFocus(selected ?? undefined);
  const refresh = usePageRefresh();
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    typedApi
      .GET("/api/v1/protocols", {
        params: { query: { q, page } },
        cache: "no-store",
        signal: controller.signal,
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "协议列表读取失败"));
        setList(data);
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setError(error instanceof Error ? error.message : "协议列表读取失败");
          setList(null);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [q, page, refresh]);
  // Prototype wIT7X--gv shows the protocol itself: the explicit choice, else the newest result.
  const shown = selected ?? list?.items[0]?.id ?? null;
  useEffect(() => {
    if (shown === null) {
      setDetail(null);
      return;
    }
    const controller = new AbortController();
    setDetailLoading(true);
    setDetailError("");
    typedApi
      .GET("/api/v1/protocols/{article_id}", {
        params: { path: { article_id: shown } },
        cache: "no-store",
        signal: controller.signal,
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data)
          throw new Error(apiError(error, "协议已撤下或不可访问，请重新查询"));
        setDetail(data);
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setDetail(null);
          setDetailError(
            error instanceof Error ? error.message : "协议读取失败",
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false);
      });
    return () => controller.abort();
  }, [shown, revision, refresh]);
  function open(id: number) {
    setSelected(id);
    setRevision((r) => r + 1);
  }
  const download = detail?.attachments[0];
  return (
    <section
      className="business-stack protocol-panel"
      ref={workspaceRef}
      aria-label="监管协议阅读区"
    >
      <section className="panel protocol-reader">
        <div className="panel-title">
          <div>
            <h2>{detail?.title ?? "监管协议"}</h2>
            {detail && (
              <p className="muted">
                发布时间：{clock(detail.published_at)}（北京时间）
                {detail.is_demo ? " · 演示内容" : ""}
              </p>
            )}
          </div>
          <div className="action-row view-heading-actions">
            {canManage && (
              <button type="button" className="outline" onClick={onManage}>
                管理协议内容
              </button>
            )}
            {download && detail && (
              <a
                className="primary export-link"
                aria-label="下载协议"
                href={`/api/v1/content/${detail.id}/attachments/${download.id}`}
              >
                <Download size={16} aria-hidden />
                下载协议
              </a>
            )}
          </div>
        </div>
        {detailError && (
          <p className="error" role="alert">
            {detailError}
          </p>
        )}
        {detailLoading && !detail && <p role="status">正在读取协议…</p>}
        {detail && (
          <section className="protocol-detail" aria-label="监管协议正文">
            <RichContent
              document={detail.rich_document}
              body={detail.body}
              articleId={detail.id}
              manage={false}
            />
            {detail.attachments.length > 0 && (
              <div className="protocol-downloads">
                <h4>协议附件</h4>
                {detail.attachments.map((item) => (
                  <a
                    key={item.id}
                    href={`/api/v1/content/${detail.id}/attachments/${item.id}`}
                  >
                    <Download size={16} />
                    <span>
                      {item.filename}
                      <small>
                        {(item.size / 1024).toFixed(1)} KiB · 发布时冻结
                      </small>
                    </span>
                  </a>
                ))}
              </div>
            )}
          </section>
        )}
        {!loading && !detailLoading && !detail && !detailError && (
          <div className="protocol-empty">
            <FileText size={32} />
            <h3>暂无已发布的监管协议</h3>
            <p>
              {canManage
                ? "在“管理协议内容”中维护正文和附件，核对受众后发布。"
                : "请等待管理员发布正式内容与附件。"}
            </p>
          </div>
        )}
      </section>
      <section className="panel protocol-versions" aria-label="全部监管协议">
        <div className="panel-title">
          <h3>全部协议</h3>
        </div>
        <form
          className="protocol-search"
          onSubmit={(event) => {
            event.preventDefault();
            setQ(draft);
            setPage(1);
            setSelected(null);
          }}
        >
          <label>
            协议名称
            <input
              aria-label="监管协议检索"
              value={draft}
              maxLength={150}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="输入协议名称或版本关键词"
            />
          </label>
          <button type="submit" disabled={loading}>
            查询协议
          </button>
          <button
            type="button"
            className="outline"
            disabled={loading}
            onClick={() => {
              setDraft("");
              setQ("");
              setPage(1);
              setSelected(null);
            }}
          >
            重置协议检索
          </button>
        </form>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div
          className="protocol-list"
          aria-label="已发布监管协议"
          aria-busy={loading}
        >
          {list?.items.map((item) => (
            <article
              className={item.id === shown ? "protocol-card current" : "protocol-card"}
              key={item.id}
            >
              <div>
                <span className="protocol-card-icon">
                  <FileText size={20} />
                </span>
                <div>
                  <h3>{item.title}</h3>
                  <p>
                    发布于 {clock(item.published_at)}（北京） ·{" "}
                    {item.attachment_count}份附件
                    {item.is_demo ? " · 演示数据" : ""}
                  </p>
                </div>
              </div>
              <button
                className="outline"
                type="button"
                disabled={loading}
                aria-current={item.id === shown || undefined}
                onClick={() => open(item.id)}
              >
                查看协议
                <ChevronRight size={14} />
              </button>
            </article>
          ))}
          {!loading && list?.total === 0 && (
            <p className="muted">当前条件下没有已发布的协议</p>
          )}
        </div>
        <div className="protocol-pagination">
          <span>
            协议第{page}页 · 共{list?.total ?? 0}条
          </span>
          <button
            type="button"
            className="outline pager-step-text"
            disabled={loading || page === 1}
            onClick={() => setPage((p) => p - 1)}
          >
            协议上一页
          </button>
          <button
            type="button"
            className="outline pager-step-text"
            disabled={loading || !list || page * list.page_size >= list.total}
            onClick={() => setPage((p) => p + 1)}
          >
            协议下一页
          </button>
        </div>
      </section>
    </section>
  );
}
