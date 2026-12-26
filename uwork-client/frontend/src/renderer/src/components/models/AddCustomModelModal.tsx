import { LinkOutlined } from "@ant-design/icons";
import { useQueryClient } from "@tanstack/react-query";
import { Alert, App, Button, Collapse, Form, Input, InputNumber, Modal, Segmented, Select, Space, Switch, Tag, Typography } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AuthCallResult } from "../../api";
import { useAuthStore } from "../../authStore";
import { describeError } from "../../copy/errors";
import { useByokProviders, useCustomModels } from "../../queries/customModels";
import { accountKey } from "../../queries/keys";
import { ModelIcon } from "./ModelIcon";

const CUSTOM_OPTIONS = [
  { value: "custom:openai", label: "自定义 · OpenAI 兼容", protocol: "openai", base_url: "" },
  { value: "custom:anthropic", label: "自定义 · Anthropic 兼容", protocol: "anthropic", base_url: "" },
  { value: "custom:systemone", label: "自定义 · System One 兼容", protocol: "systemone", base_url: "" },
] as const;

type Protocol = "openai" | "anthropic" | "systemone";
type Purpose = "chat" | "embedding" | "decision";
interface FailureDetail {
  message: string;
  technicalDetail?: string;
}
type ProbeState =
  | { status: "idle" | "pending" | "ok" }
  | { status: "error"; failure: FailureDetail };
interface SubmitFailure extends FailureDetail {
  name: string;
}

function resultFailure(result: AuthCallResult): FailureDetail {
  if (result.body.secret_pushed === false) {
    return { message: "模型已登记，但密钥尚未推送，请重试" };
  }
  const error = describeError(result);
  return {
    message: error.message,
    ...(error.technicalDetail !== undefined ? { technicalDetail: error.technicalDetail } : {}),
  };
}

export function AddCustomModelModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const providers = useByokProviders();
  const customModels = useCustomModels();
  const probeSequence = useRef(0);
  const [purpose, setPurpose] = useState<Purpose>("chat");
  const [dimensions, setDimensions] = useState<number | null>(null);
  const [decisionModel, setDecisionModel] = useState("decision-model");
  const [provider, setProvider] = useState("");
  const [protocol, setProtocol] = useState<Protocol>("openai");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [modelOptions, setModelOptions] = useState<string[]>([]);
  const [probeState, setProbeState] = useState<ProbeState>({ status: "idle" });
  const [selected, setSelected] = useState<string[]>([]);
  const [manual, setManual] = useState("");
  const [advanced, setAdvanced] = useState({ label: "", context_size: 128000, supports_thinking: false });
  const [submitting, setSubmitting] = useState(false);
  const [submitErrors, setSubmitErrors] = useState<SubmitFailure[]>([]);

  const reset = useCallback(() => {
    probeSequence.current += 1;
    setPurpose("chat");
    setDimensions(null);
    setDecisionModel("decision-model");
    setProvider("");
    setProtocol("openai");
    setBaseUrl("");
    setApiKey("");
    setModelOptions([]);
    setProbeState({ status: "idle" });
    setSelected([]);
    setManual("");
    setAdvanced({ label: "", context_size: 128000, supports_thinking: false });
    setSubmitting(false);
    setSubmitErrors([]);
  }, []);

  useEffect(() => reset(), [open, reset]);

  const added = useMemo(
    () => new Set((customModels.data ?? []).map((row) => `${row.base_url}|${row.upstream_model}`)),
    [customModels.data],
  );
  const preset = providers.data?.find((item) => item.provider === provider);
  const custom = CUSTOM_OPTIONS.find((item) => item.value === provider);
  const effectiveProtocol = preset?.protocol ?? custom?.protocol ?? protocol;
  const effectiveBaseUrl = preset?.base_url ?? baseUrl;

  const invalidateProbe = () => {
    probeSequence.current += 1;
    setModelOptions([]);
    setSelected([]);
    setProbeState({ status: "idle" });
    setSubmitErrors([]);
  };

  const choosePurpose = (next: Purpose) => {
    if (next === purpose) return;
    setPurpose(next);
    setSubmitErrors([]);
    if (next === "decision") {
      // 决策用途仅接受 System One 协议的自定义端点，不提供供应商预设与云端探测
      setProtocol("systemone");
      if (effectiveProtocol !== "systemone") {
        setProvider("");
        setBaseUrl("");
        setApiKey("");
        setManual("");
        setAdvanced({ label: "", context_size: 128000, supports_thinking: false });
        invalidateProbe();
      }
      return;
    }
    if (effectiveProtocol === "systemone") {
      setProtocol("openai");
      setProvider("");
      setBaseUrl("");
      setApiKey("");
      setManual("");
      setAdvanced({ label: "", context_size: 128000, supports_thinking: false });
      invalidateProbe();
    }
    if (next === "embedding") {
      setProtocol("openai");
      if (effectiveProtocol === "anthropic") {
        // 向量用途仅支持 OpenAI 兼容协议：清空不匹配的供应商选择后重选
        setProvider("");
        setBaseUrl("");
        setApiKey("");
        setManual("");
        setAdvanced({ label: "", context_size: 128000, supports_thinking: false });
        invalidateProbe();
      }
    }
  };

  const chooseProvider = (value: string) => {
    invalidateProbe();
    setProvider(value);
    setApiKey("");
    setManual("");
    setAdvanced({ label: "", context_size: 128000, supports_thinking: false });
    const presetHit = providers.data?.find((item) => item.provider === value);
    setProtocol(presetHit?.protocol ?? CUSTOM_OPTIONS.find((item) => item.value === value)?.protocol ?? "openai");
    setBaseUrl(presetHit?.base_url ?? "");
  };

  const connect = async () => {
    const sequence = ++probeSequence.current;
    setProbeState({ status: "pending" });
    setSubmitErrors([]);
    try {
      const result = await window.uwork.customModels.probe({
        base_url: effectiveBaseUrl,
        protocol: effectiveProtocol,
        api_key: apiKey,
      });
      // 过期探测响应不得覆盖用户已经修改过的地址、协议或密钥。
      if (sequence !== probeSequence.current) return;
      if (result.status === 200) {
        const ids = Array.from(new Set((result.body.models ?? []).map((item) => item.id)));
        setModelOptions(ids);
        setSelected((current) => current.filter((id) => ids.includes(id)));
        setProbeState({ status: "ok" });
      } else {
        setModelOptions([]);
        setSelected([]);
        setProbeState({ status: "error", failure: resultFailure(result) });
      }
    } catch {
      if (sequence !== probeSequence.current) return;
      setModelOptions([]);
      setSelected([]);
      setProbeState({
        status: "error",
        failure: { message: "连接失败，请检查地址、协议与密钥后重试" },
      });
    }
  };

  const dimensionsValid = purpose !== "embedding"
    || (dimensions !== null && Number.isInteger(dimensions) && dimensions > 0);
  const baseReady = effectiveBaseUrl.trim() !== ""
    && apiKey !== ""
    && advanced.context_size >= 1024
    && dimensionsValid
    && !customModels.isPending;
  const decisionReady = decisionModel.trim() !== ""
    && effectiveProtocol === "systemone"
    && !added.has(`${effectiveBaseUrl.trim()}|${decisionModel.trim()}`);
  const otherReady = probeState.status === "ok"
    && selected.length > 0
    && (purpose !== "embedding" || effectiveProtocol === "openai")
    && selected.every((id) => !added.has(`${effectiveBaseUrl}|${id}`));
  const canSubmit = baseReady && (purpose === "decision" ? decisionReady : otherReady);

  const submit = async () => {
    if (!canSubmit || submitting) return;
    setSubmitting(true);
    setSubmitErrors([]);
    const failures: SubmitFailure[] = [];
    const failedModels: string[] = [];
    const targets = purpose === "decision" ? [decisionModel.trim()] : selected;
    for (const name of targets) {
      try {
        const result = await window.uwork.customModels.create({
          label: selected.length > 1 ? "" : advanced.label.trim(),
          provider: preset?.provider ?? "custom",
          protocol: effectiveProtocol,
          base_url: effectiveBaseUrl.trim(),
          upstream_model: name,
          context_size: advanced.context_size,
          supports_thinking: purpose === "embedding" || purpose === "decision" ? false : advanced.supports_thinking,
          api_key: apiKey,
          purpose,
          dimensions: purpose === "embedding" ? dimensions : null,
        });
        if (result.status !== 201) {
          failedModels.push(name);
          failures.push({ name, ...resultFailure(result) });
        }
      } catch {
        failedModels.push(name);
        failures.push({ name, message: "添加失败，请重试" });
      }
    }
    void queryClient.invalidateQueries({ queryKey: accountKey(accountId, "custom-models") });
    void queryClient.invalidateQueries({ queryKey: accountKey(accountId, "model-catalog") });
    setSubmitting(false);
    if (failures.length === 0) {
      message.success(`已添加 ${selected.length} 个模型`);
      reset();
      onClose();
    } else {
      setSelected(failedModels);
      setSubmitErrors(failures);
    }
  };

  const close = () => {
    if (submitting) return;
    reset();
    onClose();
  };

  return (
    <Modal
      open={open}
      title={<span id="byok-dialog-title">添加模型</span>}
      className="uw-byok-modal"
      width={640}
      okText="校验并添加模型"
      cancelText="取消"
      confirmLoading={submitting}
      closable={!submitting}
      keyboard={!submitting}
      mask={{ closable: !submitting }}
      okButtonProps={{ disabled: !canSubmit }}
      onOk={() => void submit()}
      onCancel={close}
      destroyOnHidden
    >
      <Form layout="vertical" aria-labelledby="byok-dialog-title" onFinish={() => void submit()}>
        {providers.isError && (
          <Alert type="error" showIcon title="供应商预设读取失败，可手动填写自定义地址" />
        )}
        <Form.Item label="用途" required>
          <Segmented
            aria-label="用途"
            value={purpose}
            disabled={submitting}
            onChange={(value) => choosePurpose(value as Purpose)}
            options={[
              { value: "chat", label: "对话" },
              { value: "embedding", label: "向量" },
              { value: "decision", label: "决策" },
            ]}
          />
        </Form.Item>
        {purpose === "embedding" && (
          <Form.Item
            label="向量维度"
            htmlFor="byok-dimensions"
            required
            extra="向量用途必填正整数，须与上游模型的输出维度一致。"
          >
            <InputNumber
              id="byok-dimensions"
              aria-label="向量维度"
              value={dimensions ?? undefined}
              min={1}
              max={10_000_000}
              step={1}
              precision={0}
              disabled={submitting}
              placeholder="例如：768"
              onChange={(value) => setDimensions(value === null || value === undefined ? null : Number(value))}
            />
          </Form.Item>
        )}
        <Form.Item label="供应商" htmlFor="byok-provider" required>
          <Select
            id="byok-provider"
            aria-label="供应商"
            value={provider || undefined}
            loading={providers.isPending}
            disabled={submitting}
            onChange={chooseProvider}
            placeholder="选择供应商"
            options={[
              ...(purpose === "decision"
                ? []
                : [{
                  label: "预设",
                  options: (providers.data ?? [])
                    .filter((item) => purpose !== "embedding" || item.protocol === "openai")
                    .map((item) => ({
                      value: item.provider,
                      label: (
                        <span className="uw-byok-option">
                          <ModelIcon iconUrl={item.icon_url} size={20} />
                          <span>{item.label}</span>
                        </span>
                      ),
                    })),
                }]),
              {
                label: "自定义",
                options: CUSTOM_OPTIONS
                  .filter((item) => purpose === "decision"
                    ? item.protocol === "systemone"
                    : item.protocol !== "systemone"
                      && (purpose !== "embedding" || item.protocol === "openai"))
                  .map((item) => ({
                    value: item.value,
                    label: (
                      <span className="uw-byok-option">
                        <ModelIcon custom size={20} />
                        <span>{item.label}</span>
                      </span>
                    ),
                  })),
              },
            ]}
          />
        </Form.Item>
        {custom !== undefined && (
          <Form.Item label="协议" htmlFor="byok-protocol" required>
            <Select
              id="byok-protocol"
              aria-label="协议"
              value={protocol}
              disabled={submitting}
              onChange={(value) => {
                invalidateProbe();
                setProtocol(value);
              }}
              options={purpose === "decision"
                ? [{ value: "systemone", label: "System One 兼容" }]
                : purpose === "embedding"
                  ? [{ value: "openai", label: "OpenAI 兼容" }]
                  : [
                    { value: "openai", label: "OpenAI 兼容" },
                    { value: "anthropic", label: "Anthropic 兼容" },
                  ]}
            />
          </Form.Item>
        )}
        {preset === undefined && (
          <Form.Item label="API 地址" htmlFor="byok-base-url" required>
            <Input
              id="byok-base-url"
              aria-label="API 地址"
              value={baseUrl}
              disabled={submitting}
              autoCapitalize="none"
              spellCheck={false}
              placeholder={purpose === "decision"
                ? "https://decision.example.com/systemone"
                : "https://api.example.com/v1"}
              onChange={(event) => {
                invalidateProbe();
                setBaseUrl(event.target.value);
              }}
            />
          </Form.Item>
        )}
        <Form.Item
          label={(
            <span>
              API Key
              {preset?.key_url && (
                <Typography.Link
                  href={preset.key_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(event) => {
                    // 主窗不开新窗（navigation-guard 恒 deny）：外链一律经 chat:openExternal 白名单外开
                    event.preventDefault();
                    void window.uwork?.chat?.openExternal?.(preset.key_url);
                  }}
                >
                  {" "}获取 API Key <LinkOutlined aria-hidden />
                </Typography.Link>
              )}
            </span>
          )}
          htmlFor="byok-api-key"
          required
          extra={purpose === "decision" ? undefined : (
            <Button
              type="default"
              className="uw-byok-connect"
              loading={probeState.status === "pending"}
              disabled={submitting}
              onClick={() => void connect()}
            >
              连接
            </Button>
          )}
        >
          <Input.Password
            id="byok-api-key"
            aria-label="API Key"
            value={apiKey}
            disabled={submitting}
            autoCapitalize="none"
            spellCheck={false}
            placeholder="请输入 API Key"
            onChange={(event) => {
              invalidateProbe();
              setApiKey(event.target.value);
            }}
          />
        </Form.Item>
        {probeState.status === "error" && (
          <Alert
            type="error"
            showIcon
            title={probeState.failure.message}
            description={probeState.failure.technicalDetail !== undefined ? (
              <Collapse
                size="small"
                items={[{
                  key: "detail",
                  label: "技术详情",
                  children: (
                    <Typography.Text type="secondary" code>
                      {probeState.failure.technicalDetail}
                    </Typography.Text>
                  ),
                }]}
              />
            ) : undefined}
          />
        )}
        {purpose === "decision" ? (
          <Form.Item label="模型名" htmlFor="byok-decision-model" required>
            <Input
              id="byok-decision-model"
              aria-label="模型名"
              value={decisionModel}
              disabled={submitting}
              autoCapitalize="none"
              spellCheck={false}
              placeholder="例如：decision-model"
              onChange={(event) => setDecisionModel(event.target.value)}
            />
          </Form.Item>
        ) : (
          <Form.Item label="模型" htmlFor="byok-models" required>
            <Select
              id="byok-models"
              aria-label="模型"
              mode="multiple"
              value={selected}
              disabled={submitting || probeState.status !== "ok"}
              onChange={setSelected}
              placeholder="选择模型"
              options={modelOptions.map((id) => {
                const exists = added.has(`${effectiveBaseUrl}|${id}`);
                return {
                  value: id,
                  disabled: exists,
                  label: (
                    <span className="uw-byok-option">
                      <ModelIcon iconUrl={preset?.icon_url} custom={preset === undefined} size={20} />
                      <span>{id}{exists && <Tag>已添加</Tag>}</span>
                    </span>
                  ),
                };
              })}
            />
            <Space className="uw-byok-manual">
              <Input
                aria-label="手填模型名"
                value={manual}
                disabled={submitting || probeState.status !== "ok"}
                autoCapitalize="none"
                spellCheck={false}
                placeholder="列表里没有？手填模型名"
                onChange={(event) => setManual(event.target.value)}
              />
              <Button
                type="default"
                disabled={probeState.status !== "ok" || manual.trim() === "" || submitting}
                onClick={() => {
                  const name = manual.trim();
                  if (name === "" || added.has(`${effectiveBaseUrl}|${name}`)) return;
                  setModelOptions((current) => current.includes(name) ? current : [...current, name]);
                  setSelected((current) => current.includes(name) ? current : [...current, name]);
                  setManual("");
                }}
              >
                添加到列表
              </Button>
            </Space>
          </Form.Item>
        )}
        <Collapse
          size="small"
          items={[{
            key: "advanced",
            label: "高级设置",
            children: (
              <>
                <Form.Item label="显示名称" htmlFor="byok-label">
                  <Input
                    id="byok-label"
                    aria-label="显示名称"
                    value={advanced.label}
                    maxLength={60}
                    disabled={submitting}
                    placeholder="默认使用模型名"
                    onChange={(event) => setAdvanced({ ...advanced, label: event.target.value })}
                  />
                </Form.Item>
                {purpose === "chat" && (
                  <>
                    <Form.Item label="上下文窗口（tokens）" htmlFor="byok-context-size">
                      <InputNumber
                        id="byok-context-size"
                        aria-label="上下文窗口（tokens）"
                        value={advanced.context_size}
                        min={1024}
                        max={10_000_000}
                        step={1024}
                        disabled={submitting}
                        onChange={(value) => setAdvanced({ ...advanced, context_size: Number(value ?? 128000) })}
                      />
                    </Form.Item>
                    <Form.Item label="支持思考" htmlFor="byok-thinking">
                      <Switch
                        id="byok-thinking"
                        aria-label="支持思考"
                        checked={advanced.supports_thinking}
                        disabled={submitting}
                        onChange={(checked) => setAdvanced({ ...advanced, supports_thinking: checked })}
                      />
                    </Form.Item>
                  </>
                )}
              </>
            ),
          }]}
        />
        {submitErrors.length > 0 && (
          <Alert
            type="error"
            showIcon
            title={submitErrors.map((failure) => `${failure.name}：${failure.message}`).join("；")}
            description={submitErrors.some((failure) => failure.technicalDetail !== undefined) ? (
              <Collapse
                size="small"
                items={[{
                  key: "detail",
                  label: "技术详情",
                  children: submitErrors
                    .filter((failure) => failure.technicalDetail !== undefined)
                    .map((failure) => (
                      <div key={failure.name}>
                        <Typography.Text type="secondary" code>
                          {`${failure.name}：${failure.technicalDetail}`}
                        </Typography.Text>
                      </div>
                    )),
                }]}
              />
            ) : undefined}
          />
        )}
      </Form>
    </Modal>
  );
}
