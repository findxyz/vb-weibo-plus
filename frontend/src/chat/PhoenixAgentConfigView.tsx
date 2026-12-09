import { useEffect, useRef, useState } from 'react';
import {
  createQaAgent,
  deleteQaAgent,
  fetchQaAgentOptions,
  HttpError,
  probeQaAgentOptions,
  updateQaAgent,
  type GroupQaAgent,
  type GroupQaAgentInput,
  type GroupQaOption,
} from './api';

const EMPTY_AGENT_FORM: GroupQaAgentInput = {
  name: '',
  provider: 'acp',
  commandPath: '',
  proxy: '',
  model: '',
  effort: '',
};

type Props = {
  agents: GroupQaAgent[];
  onAgentSaved: (saved: GroupQaAgent) => void;
  onAgentDeleted: (id: string) => void;
  onBack: () => void;
};

export default function PhoenixAgentConfigView({
  agents,
  onAgentSaved,
  onAgentDeleted,
  onBack,
}: Props) {
  const [editingAgentId, setEditingAgentId] = useState<string | null>(null);
  const [agentForm, setAgentForm] = useState<GroupQaAgentInput>(EMPTY_AGENT_FORM);
  const [agentSaving, setAgentSaving] = useState(false);
  const [agentError, setAgentError] = useState('');
  const [discoveredModels, setDiscoveredModels] = useState<GroupQaOption[]>([]);
  const [discoveredEfforts, setDiscoveredEfforts] = useState<GroupQaOption[]>([]);
  const [verified, setVerified] = useState(false);
  const [verifyNotice, setVerifyNotice] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const optionsRequestSeqRef = useRef(0);

  useEffect(() => {
    if (!drawerOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopImmediatePropagation();
        setDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [drawerOpen]);

  const editingAgent = editingAgentId
    ? (agents.find((item) => item.id === editingAgentId) ?? null)
    : null;

  function startEditAgent(agent: GroupQaAgent) {
    const seq = ++optionsRequestSeqRef.current;
    setDrawerOpen(false);
    setEditingAgentId(agent.id);
    setAgentError('');
    setVerifyNotice('');
    setDiscoveredModels([]);
    setDiscoveredEfforts([]);
    setVerified(true);
    setAgentForm({
      name: agent.name,
      provider: 'acp',
      commandPath: agent.commandPath,
      proxy: agent.proxy,
      model: agent.model,
      effort: agent.effort,
    });
    void fetchQaAgentOptions(agent.id)
      .then((options) => {
        if (optionsRequestSeqRef.current !== seq) return;
        setDiscoveredModels(options.models);
        setDiscoveredEfforts(options.efforts);
      })
      .catch(() => undefined);
  }

  function resetAgentForm() {
    optionsRequestSeqRef.current += 1;
    setDrawerOpen(false);
    setEditingAgentId(null);
    setAgentError('');
    setVerifyNotice('');
    setDiscoveredModels([]);
    setDiscoveredEfforts([]);
    setVerified(false);
    setAgentForm(EMPTY_AGENT_FORM);
  }

  function updateConnectionField(field: 'commandPath' | 'proxy', value: string) {
    optionsRequestSeqRef.current += 1;
    setAgentForm((prev) => ({ ...prev, [field]: value }));
    setVerified(false);
    setVerifyNotice('');
    setAgentError('');
    setDiscoveredModels([]);
    setDiscoveredEfforts([]);
  }

  async function handleVerify() {
    const commandPath = agentForm.commandPath.trim();
    const proxy = agentForm.proxy.trim();
    if (verifying || !commandPath) return;
    const seq = ++optionsRequestSeqRef.current;
    setAgentError('');
    setVerifyNotice('');
    setVerifying(true);
    try {
      const canUseSaved =
        editingAgent !== null &&
        editingAgent.commandPath.trim() === commandPath &&
        editingAgent.proxy.trim() === proxy;
      const options = canUseSaved
        ? await fetchQaAgentOptions(editingAgent.id)
        : await probeQaAgentOptions(commandPath, proxy);
      if (optionsRequestSeqRef.current !== seq) return;
      setDiscoveredModels(options.models);
      setDiscoveredEfforts(options.efforts);
      setVerified(true);
      setAgentForm((prev) => {
        const matchedModel = options.models.find(
          (item) => item.value === prev.model || item.name === prev.model,
        );
        const matchedEffort = options.efforts.find(
          (item) => item.value === prev.effort || item.name === prev.effort,
        );
        return {
          ...prev,
          model: matchedModel?.value ?? options.models[0]?.value ?? '',
          effort: matchedEffort?.value ?? options.efforts[0]?.value ?? '',
        };
      });
      setVerifyNotice(
        options.models.length > 0 || options.efforts.length > 0
          ? '校验通过，已自动填充模型与思考强度。'
          : '校验通过，该智能体将使用默认模型与思考强度。',
      );
    } catch (error) {
      setVerified(false);
      setDiscoveredModels([]);
      setDiscoveredEfforts([]);
      setAgentError(
        error instanceof HttpError ? error.message : '校验失败，请检查启动命令与代理。',
      );
    } finally {
      setVerifying(false);
    }
  }

  async function handleSaveAgent() {
    if (agentSaving || !verified) return;
    setAgentError('');
    setAgentSaving(true);
    try {
      const payload: GroupQaAgentInput = { ...agentForm, provider: 'acp' };
      const saved = editingAgentId
        ? await updateQaAgent(editingAgentId, payload)
        : await createQaAgent(payload);
      onAgentSaved(saved);
      resetAgentForm();
    } catch (error) {
      setAgentError(error instanceof HttpError ? error.message : '保存智能体配置失败。');
    } finally {
      setAgentSaving(false);
    }
  }

  async function handleDeleteAgent(id: string) {
    setAgentError('');
    try {
      await deleteQaAgent(id);
      onAgentDeleted(id);
      if (editingAgentId === id) resetAgentForm();
    } catch (error) {
      setAgentError(error instanceof HttpError ? error.message : '删除智能体配置失败。');
    }
  }

  const hasCurrentModel =
    !agentForm.model || discoveredModels.some((item) => item.value === agentForm.model);
  const hasCurrentEffort =
    !agentForm.effort || discoveredEfforts.some((item) => item.value === agentForm.effort);
  const canSubmit =
    !agentSaving &&
    !verifying &&
    verified &&
    Boolean(agentForm.name.trim()) &&
    Boolean(agentForm.commandPath.trim());

  return (
    <div className="phoenix-qa-config-view" aria-label="智能体配置">
      <div className="phoenix-qa-config-toolbar">
        <button type="button" className="phoenix-qa-tool" onClick={onBack}>
          <span className="phoenix-qa-emoji" aria-hidden="true">
            ⬅️
          </span>
          返回对话
        </button>
        <button
          type="button"
          className="phoenix-qa-tool"
          aria-expanded={drawerOpen}
          onClick={() => setDrawerOpen((value) => !value)}
        >
          <span className="phoenix-qa-emoji" aria-hidden="true">
            📋
          </span>
          {`已配置（${agents.length}）`}
        </button>
        <div className="phoenix-qa-topbar-right">
          <button type="button" className="phoenix-qa-tool" onClick={resetAgentForm}>
            <span className="phoenix-qa-emoji" aria-hidden="true">
              ➕
            </span>
            新增
          </button>
        </div>
      </div>

      <div className="phoenix-qa-config">
        <div className="phoenix-qa-config-form">
          <label className="phoenix-qa-form-field">
            <span>配置名称</span>
            <input
              type="text"
              autoComplete="off"
              value={agentForm.name}
              placeholder="例如：主力智能体"
              onChange={(event) => setAgentForm((prev) => ({ ...prev, name: event.target.value }))}
            />
          </label>
          <div className="phoenix-qa-form-field">
            <label htmlFor="phoenix-qa-proxy-field">代理地址（可选，国内 Agent 留空）</label>
            <div className="phoenix-qa-command-row">
              <input
                id="phoenix-qa-proxy-field"
                type="text"
                autoComplete="off"
                value={agentForm.proxy}
                placeholder="例如：http://127.0.0.1:7897"
                onChange={(event) => updateConnectionField('proxy', event.target.value)}
              />
              <button
                type="button"
                className="phoenix-qa-tool"
                onClick={() => {
                  if (agentForm.proxy !== 'http://127.0.0.1:7897') {
                    updateConnectionField('proxy', 'http://127.0.0.1:7897');
                  }
                }}
              >
                <span className="phoenix-qa-emoji" aria-hidden="true">
                  🌐
                </span>
                填入示例
              </button>
            </div>
          </div>
          <div className="phoenix-qa-form-field">
            <label htmlFor="phoenix-qa-command-field">ACP 启动命令与参数</label>
            <div className="phoenix-qa-command-row">
              <input
                id="phoenix-qa-command-field"
                type="text"
                autoComplete="off"
                value={agentForm.commandPath}
                placeholder="例如：C:/tools/agent.exe acp"
                onChange={(event) => updateConnectionField('commandPath', event.target.value)}
              />
              <button
                type="button"
                className="phoenix-qa-tool"
                disabled={verifying || !agentForm.commandPath.trim()}
                onClick={() => {
                  void handleVerify();
                }}
              >
                <span className="phoenix-qa-emoji" aria-hidden="true">
                  🔍
                </span>
                {verifying ? '校验中…' : '校验'}
              </button>
            </div>
          </div>
          <div className="phoenix-qa-form-row">
            <label className="phoenix-qa-form-field">
              <span>模型</span>
              <select
                id="phoenix-qa-model-field"
                className="phoenix-qa-select"
                value={agentForm.model}
                disabled={!verified}
                onChange={(event) =>
                  setAgentForm((prev) => ({
                    ...prev,
                    model: event.target.value,
                  }))
                }
              >
                <option value="">{verified ? '默认模型' : '校验后可选'}</option>
                {!hasCurrentModel && <option value={agentForm.model}>{agentForm.model}</option>}
                {discoveredModels.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.value}
                  </option>
                ))}
              </select>
            </label>
            <label className="phoenix-qa-form-field">
              <span>思考强度</span>
              <select
                aria-label="思考强度"
                className="phoenix-qa-select"
                value={agentForm.effort}
                disabled={!verified}
                onChange={(event) =>
                  setAgentForm((prev) => ({ ...prev, effort: event.target.value }))
                }
              >
                <option value="">{verified ? '默认强度' : '校验后可选'}</option>
                {!hasCurrentEffort && <option value={agentForm.effort}>{agentForm.effort}</option>}
                {discoveredEfforts.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.value}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {verifyNotice && <p className="phoenix-qa-verify-ok">{verifyNotice}</p>}
          {agentError && (
            <p className="phoenix-qa-error" role="alert">
              {agentError}
            </p>
          )}
          <div className="phoenix-qa-form-actions">
            <button
              type="button"
              className="phoenix-qa-tool"
              disabled={!canSubmit}
              onClick={() => {
                void handleSaveAgent();
              }}
            >
              <span className="phoenix-qa-emoji" aria-hidden="true">
                💾
              </span>
              {editingAgentId ? '保存修改' : '添加配置'}
            </button>
            {editingAgentId && (
              <button type="button" className="phoenix-qa-tool" onClick={resetAgentForm}>
                <span className="phoenix-qa-emoji" aria-hidden="true">
                  ↩️
                </span>
                取消编辑
              </button>
            )}
            {!verified && <span className="phoenix-qa-form-tip">请先点击「校验」通过后再保存</span>}
          </div>
        </div>
      </div>

      {drawerOpen && (
        <>
          <button
            type="button"
            className="phoenix-qa-drawer-veil"
            aria-label="收起已配置列表"
            onClick={() => setDrawerOpen(false)}
          />
          <aside
            className="phoenix-qa-sidebar phoenix-qa-drawer phoenix-qa-agent-drawer"
            aria-label="已配置智能体"
          >
            <div className="phoenix-qa-sidebar-heading">
              <h3>
                <span className="phoenix-qa-emoji" aria-hidden="true">
                  📋
                </span>
                已配置
              </h3>
              <button
                type="button"
                className="phoenix-qa-tool"
                onClick={() => setDrawerOpen(false)}
              >
                <span className="phoenix-qa-emoji" aria-hidden="true">
                  ⬅️
                </span>
                收起
              </button>
            </div>
            <div className="phoenix-qa-agent-drawer-list">
              {agents.length === 0 ? (
                <p className="phoenix-qa-empty">尚未添加智能体配置，请在右侧填写并校验后添加。</p>
              ) : (
                agents.map((item) => (
                  <div
                    key={item.id}
                    className={`phoenix-qa-agent-card${item.id === editingAgentId ? ' active' : ''}`}
                  >
                    <div className="phoenix-qa-agent-card-top">
                      <span className="phoenix-qa-agent-card-name">{item.name}</span>
                    </div>
                    <div className="phoenix-qa-agent-card-actions">
                      <button
                        type="button"
                        className="phoenix-qa-tool"
                        onClick={() => startEditAgent(item)}
                      >
                        <span className="phoenix-qa-emoji" aria-hidden="true">
                          ✏️
                        </span>
                        编辑
                      </button>
                      <button
                        type="button"
                        className="phoenix-qa-tool"
                        aria-label={`删除配置 ${item.name}`}
                        onClick={() => {
                          void handleDeleteAgent(item.id);
                        }}
                      >
                        <span className="phoenix-qa-emoji" aria-hidden="true">
                          🗑️
                        </span>
                        删除
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </aside>
        </>
      )}
    </div>
  );
}
