"use client";

import { useEffect, useState } from "react";
import { ChevronDown, Download } from "lucide-react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { RichContent } from "./rich-document";
import { usePageRefresh } from "./page-refresh";

type Protocol = ApiSchemas["ProtocolDetail"];

export function ProtocolPanel() {
  const [protocol, setProtocol] = useState<Protocol | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const refresh = usePageRefresh();

  useEffect(() => {
    const controller = new AbortController();
    const options = { cache: "no-store", signal: controller.signal } as const;
    setLoading(true);
    setError("");

    async function loadCurrentProtocol() {
      const list = await typedApi.GET("/api/v1/protocols", options);
      if (controller.signal.aborted) return;
      if (!list.data) throw new Error(apiError(list.error, "协议读取失败"));

      const latest = list.data.items[0];
      if (!latest) {
        setProtocol(null);
        return;
      }

      const detail = await typedApi.GET("/api/v1/protocols/{article_id}", {
        ...options,
        params: { path: { article_id: latest.id } },
      });
      if (controller.signal.aborted) return;
      if (!detail.data) throw new Error(apiError(detail.error, "协议读取失败"));
      setProtocol(detail.data);
    }

    void loadCurrentProtocol()
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setProtocol(null);
        setError(reason instanceof Error ? reason.message : "协议读取失败");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [refresh]);

  return (
    <section
      className="panel protocol-reader"
      aria-label="监管协议阅读区"
      aria-busy={loading}
    >
      {loading ? (
        <p className="muted" role="status">正在读取协议…</p>
      ) : error ? (
        <p className="error" role="alert">{error}</p>
      ) : protocol ? (
        <>
          <header className="protocol-reader-header">
            <div>
              <h2>{protocol.title}</h2>
              {protocol.is_demo && <span className="muted">演示内容</span>}
            </div>
            <ProtocolDownload protocol={protocol} />
          </header>
          <section className="protocol-reader-body" aria-label="监管协议正文">
            <RichContent
              document={protocol.rich_document}
              body={protocol.body}
              articleId={protocol.id}
              manage={false}
            />
          </section>
        </>
      ) : (
        <p className="muted" role="status">暂无已发布的监管协议</p>
      )}
    </section>
  );
}

function ProtocolDownload({ protocol }: { protocol: Protocol }) {
  const [first, ...remaining] = protocol.attachments;
  if (!first) return null;

  const fileUrl = (id: number) =>
    `/api/v1/content/${protocol.id}/attachments/${id}`;

  if (!remaining.length) {
    return (
      <a className="protocol-download-action" href={fileUrl(first.id)}>
        <Download size={16} aria-hidden />
        下载协议
      </a>
    );
  }

  return (
    <details className="protocol-download-menu">
      <summary className="protocol-download-action">
        <Download size={16} aria-hidden />
        下载协议
        <ChevronDown size={14} aria-hidden />
      </summary>
      <ul>
        {protocol.attachments.map((file) => (
          <li key={file.id}><a href={fileUrl(file.id)}>{file.filename}</a></li>
        ))}
      </ul>
    </details>
  );
}
