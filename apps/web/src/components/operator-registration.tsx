"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { FileText, Upload, X, Zap } from "lucide-react";
import { typedApi, apiError, type ApiSchemas } from "../lib/typed-api";
import { LoginCaptcha } from "./login-captcha";

// Prototype HfCrDIMuhD: one-page operator registration; the account is issued on approval.
type Kind = "business_license" | "other_materials";
// The business flow requires the licence (营业执照); other materials stay optional.
const slots: { kind: Kind; title: string; hint: string; label: string; required?: boolean }[] = [
  {
    kind: "business_license",
    required: true,
    title: "营业执照",
    hint: "营业执照",
    label: "上传营业执照",
  },
  {
    kind: "other_materials",
    title: "其他材料",
    hint: "其他补充资质材料",
    label: "上传其他补充资质材料",
  },
];
const accepted = ["application/pdf", "image/png", "image/jpeg"];
const empty = {
  company_name: "",
  credit_code: "",
  district: "",
  registration_address: "",
  contact_name: "",
  contact_phone: "",
};

export function OperatorRegistration() {
  const [options, setOptions] = useState<
    ApiSchemas["OperatorRegistrationOptions"] | null
  >(null);
  const [form, setForm] = useState(empty);
  const [files, setFiles] = useState<Record<Kind, File[]>>({
    business_license: [],
    other_materials: [],
  });
  const [codeNotice, setCodeNotice] = useState<{
    blocking: boolean;
    text: string;
  } | null>(null);
  const [captcha, setCaptcha] = useState<ApiSchemas["LoginCaptcha"] | null>(
    null,
  );
  const [answer, setAnswer] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<
    ApiSchemas["OperatorRegistrationReceipt"] | null
  >(null);
  const lookedUp = useRef("");

  useEffect(() => {
    const controller = new AbortController();
    typedApi
      .GET("/api/v1/auth/operator-registration/options", {
        signal: controller.signal,
        cache: "no-store",
      })
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        if (!data) throw new Error(apiError(error, "注册入口读取失败"));
        setOptions(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, []);

  const set = (key: keyof typeof empty) => (value: string) =>
    setForm((current) => ({ ...current, [key]: value }));

  async function lookup(raw: string) {
    const code = raw.trim().toUpperCase();
    if (!/^[0-9A-Z]{18}$/.test(code) || lookedUp.current === code) return;
    lookedUp.current = code;
    const { data } = await typedApi.GET(
      "/api/v1/auth/operator-registration/lookup",
      { params: { query: { credit_code: code } }, cache: "no-store" },
    );
    if (!data || data.state === "new") {
      setCodeNotice(null);
      return;
    }
    if (data.state === "rejected" && data.prefill) {
      // Prototype note: a rejected company re-applying gets its earlier entries back.
      const prefill = data.prefill;
      setForm((current) => ({
        ...current,
        company_name: prefill.company_name,
        district: prefill.district ?? current.district,
        registration_address: prefill.registration_address,
      }));
      setCodeNotice({ blocking: false, text: data.message });
      return;
    }
    setCodeNotice({ blocking: true, text: data.message });
  }

  function addFiles(kind: Kind, list: FileList | null) {
    if (!list || !options) return;
    const chosen = Array.from(list);
    const total =
      files.business_license.length + files.other_materials.length;
    if (total + chosen.length > options.max_files) {
      setError(`资质材料最多${options.max_files}份`);
      return;
    }
    const invalid = chosen.find(
      (f) => !accepted.includes(f.type) || f.size > options.max_file_bytes,
    );
    if (invalid) {
      setError(`${invalid.name}：仅支持 jpg、jpeg、png、pdf，单个不超过10MB`);
      return;
    }
    setError("");
    setFiles((current) => ({
      ...current,
      [kind]: [...current[kind], ...chosen],
    }));
  }

  async function submit() {
    if (!captcha) return;
    if (!files.business_license.length) {
      setError("请上传营业执照");
      return;
    }
    setBusy(true);
    setError("");
    const body = new FormData();
    for (const [key, value] of Object.entries(form))
      body.set(key, value.trim());
    body.set("credit_code", form.credit_code.trim().toUpperCase());
    body.set("captcha_id", captcha.captcha_id);
    body.set("captcha_answer", answer);
    for (const file of files.business_license)
      body.append("business_license", file);
    for (const file of files.other_materials)
      body.append("other_materials", file);
    try {
      const { data, error } = await typedApi.POST(
        "/api/v1/auth/operator-registration",
        {
          body: {
            ...form,
            captcha_id: captcha.captcha_id,
            captcha_answer: answer,
          },
          bodySerializer: () => body,
        },
      );
      if (!data) throw new Error(apiError(error, "注册申请提交失败"));
      setReceipt(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "注册申请提交失败");
      setRefresh((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login operator-register">
      <section className="intro">
        <div className="brand register-brand">
          <Zap />
          <div>
            充电设施运营服务平台
            <small>福州市新能源汽车充电基础设施 · 运营商端</small>
          </div>
        </div>
        <h1>充电运营企业入驻注册</h1>
        <p>
          充换电场站运营商在线提交企业信息与资质材料，经监管端审核通过后开通运营账号，即可办理场站接入、补贴申报与星级评价。
        </p>
        <ol className="register-steps">
          <li>填写企业基本信息与联系方式</li>
          <li>上传资质材料</li>
          <li>提交注册申请，等待监管审核</li>
        </ol>
      </section>
      <section className="register-main">
        <h2>企业注册申请</h2>
        {receipt ? (
          <section className="panel register-done" role="status">
            <h3>注册申请已提交，等待监管审核</h3>
            <p>
              审核结果将以短信通知至 {receipt.contact_phone_masked}
              。审核通过后，登录账号为该手机号，初始密码随短信发送，首次登录需修改密码。
            </p>
            <Link className="primary" href="/?entry=operator">
              返回登录
            </Link>
          </section>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <section className="panel register-section">
              <h3>企业信息</h3>
              <label>
                <span className="required">企业名称</span>
                <input
                  aria-label="企业名称"
                  placeholder="请输入企业名称"
                  value={form.company_name}
                  onChange={(e) => set("company_name")(e.target.value)}
                  required
                  maxLength={150}
                  disabled={busy}
                />
              </label>
              <label>
                <span className="required">统一社会信用代码</span>
                <input
                  aria-label="统一社会信用代码"
                  placeholder="请输入统一社会信用代码"
                  value={form.credit_code}
                  onChange={(e) => {
                    set("credit_code")(e.target.value);
                    if (codeNotice) setCodeNotice(null);
                    lookedUp.current = "";
                  }}
                  onBlur={(e) => void lookup(e.target.value)}
                  required
                  pattern="[0-9A-Za-z]{18}"
                  title="18位统一社会信用代码"
                  maxLength={18}
                  disabled={busy}
                />
              </label>
              {codeNotice && (
                <p
                  className={codeNotice.blocking ? "field-error" : "field-note"}
                  role={codeNotice.blocking ? "alert" : "status"}
                >
                  {codeNotice.text}
                  {codeNotice.blocking &&
                    codeNotice.text.includes("登录") && (
                      <>
                        {" "}
                        <Link href="/?entry=operator">前往登录</Link>
                      </>
                    )}
                </p>
              )}
              <label>
                <span className="required">所属区域</span>
                <select
                  aria-label="所属区域"
                  value={form.district}
                  onChange={(e) => set("district")(e.target.value)}
                  required
                  disabled={busy}
                >
                  <option value="">请选择所属区域</option>
                  {options?.districts.map((d) => (
                    <option key={d} value={d}>
                      福州市 · {d}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span className="required">企业注册地址</span>
                <input
                  aria-label="企业注册地址"
                  placeholder="请填写营业执照上的注册地址"
                  value={form.registration_address}
                  onChange={(e) => set("registration_address")(e.target.value)}
                  required
                  maxLength={255}
                  disabled={busy}
                />
              </label>
            </section>
            <section className="panel register-section">
              <h3>联系人信息</h3>
              <label>
                <span className="required">联系人姓名</span>
                <input
                  aria-label="联系人姓名"
                  placeholder="请输入联系人姓名"
                  value={form.contact_name}
                  onChange={(e) => set("contact_name")(e.target.value)}
                  required
                  maxLength={100}
                  autoComplete="name"
                  disabled={busy}
                />
              </label>
              <label>
                <span className="required">联系人手机</span>
                <input
                  aria-label="联系人手机"
                  placeholder="请输入联系人手机号码"
                  value={form.contact_phone}
                  onChange={(e) => set("contact_phone")(e.target.value)}
                  required
                  pattern="1[3-9][0-9]{9}"
                  title="11位手机号码"
                  inputMode="tel"
                  autoComplete="tel"
                  disabled={busy}
                />
              </label>
              <p className="field-note">
                手机号码将用于查收审核通过后的账号及密码，请填写有效号码
              </p>
            </section>
            <section className="panel register-section">
              <div className="register-section-head">
                <h3>资质材料</h3>
                <span>支持 jpg、jpeg、png、pdf，单个 ≤ 10MB</span>
              </div>
              <div className="register-materials">
                {slots.map((slot) => (
                  <div className="register-material" key={slot.kind}>
                    <strong className={slot.required ? "required" : undefined}>
                      {slot.title}
                    </strong>
                    <small>{slot.hint}</small>
                    {files[slot.kind].map((file, index) => (
                      <span className="register-file" key={file.name + index}>
                        <FileText aria-hidden />
                        {file.name}
                        <button
                          type="button"
                          aria-label={`移除${file.name}`}
                          disabled={busy}
                          onClick={() =>
                            setFiles((current) => ({
                              ...current,
                              [slot.kind]: current[slot.kind].filter(
                                (_, i) => i !== index,
                              ),
                            }))
                          }
                        >
                          <X aria-hidden />
                        </button>
                      </span>
                    ))}
                    <label className="register-upload">
                      <Upload aria-hidden />
                      点击上传
                      <input
                        type="file"
                        aria-label={slot.label}
                        accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
                        multiple
                        disabled={busy || !options}
                        onChange={(e) => {
                          addFiles(slot.kind, e.target.files);
                          e.target.value = "";
                        }}
                      />
                    </label>
                  </div>
                ))}
              </div>
            </section>
            <section className="panel register-section register-captcha">
              <LoginCaptcha
                value={captcha}
                onReady={setCaptcha}
                answer={answer}
                onAnswer={setAnswer}
                refreshKey={refresh}
                busy={busy}
              />
            </section>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            {options && !options.enabled && (
              <p className="muted">当前未开放企业注册。</p>
            )}
            <div className="register-actions">
              <Link className="outline" href="/?entry=operator">
                返回登录
              </Link>
              <button
                className="primary"
                disabled={
                  busy ||
                  !captcha ||
                  !options?.enabled ||
                  Boolean(codeNotice?.blocking)
                }
              >
                {busy ? "正在提交…" : "提交注册申请"}
              </button>
            </div>
          </form>
        )}
      </section>
    </main>
  );
}
