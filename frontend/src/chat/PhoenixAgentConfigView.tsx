import { useState } from 'react';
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

export function formatAgentMeta(provider: string, model: string, effort: string): string {
  const parts = [provider.toUpperCase(), model || '默认模型'];
  if (effort) parts.push(effort);
  return parts.join(' · ');
}

type Props = {
  agents: GroupQaAgent[];
  selectedAgentId: string;
  onSelectAgent: (id: string) => void;
  onAgentSaved: (saved: GroupQaAgent) => void;
  onAgentDeleted: (id: string) => void;
  onBack: () => void;
};

export default function PhoenixAgentConfigView({
  agents,
  selectedAgentId,
  onSelectAgent,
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
  const [optionsProbed, setOptionsProbed] = useState(false);
  const [optionsLoading, setOptionsLoading] = useState(false);

  const editingAgent = editingAgentId
    ? (agents.find((item) => item.id === editingAgentId) ?? null)
    : null;

  function startEditAgent(agent: GroupQaAgent) {
    setEditingAgentId(agent.id);
    setAgentError('');
    setDiscoveredModels([]);
    setDiscoveredEfforts([]);
    setOptionsProbed(false);
    setAgentForm({
      name: agent.name,
      provider: 'acp',
      commandPath: agent.commandPath,
      proxy: agent.proxy,
      model: agent.model,
      effort: agent.effort,
    });
  }

  function resetAgentForm() {
    setEditingAgentId(null);
    setAgentError('');
    setDiscoveredModels([]);
    setDiscoveredEfforts([]);
    setOptionsProbed(false);
    setAgentForm(EMPTY_AGENT_FORM);
  }

  async function handleDiscoverOptions() {
    const commandPath = agentForm.commandPath.trim();
    const proxy = agentForm.proxy.trim();
    if (optionsLoading || !commandPath) return;
    setAgentError('');
    setOptionsLoading(true);
    try {
      const canUseSaved =
        editingAgent !== null &&
        editingAgent.commandPath.trim() === commandPath &&
        editingAgent.proxy.trim() === proxy;
      const options = canUseSaved
        ? await fetchQaAgentOptions(editingAgent.id)
        : await probeQaAgentOptions(commandPath, proxy);
      setDiscoveredModels(options.models);
      setDiscoveredEfforts(options.efforts);
      setOptionsProbed(true);
      if (options.models.length === 0 && options.efforts.length === 0) {
        setAgentError('该智能体未返回可选模型或思考强度，保存后将使用默认配置。');
      }
    } catch (error) {
      setAgentError(error instanceof HttpError ? error.message : '探测模型与思考强度失败。');
    } finally {
      setOptionsLoading(false);
    }
  }

  async function handleSaveAgent() {
    if (agentSaving) return;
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
    !agentForm.model ||
    discoveredModels.some(
      (item) => item.value === agentForm.model || item.name === agentForm.model,
    );
  const hasCurrentEffort =
    !agentForm.effort ||
    discoveredEfforts.some(
      (item) => item.value === agentForm.effort || item.name === agentForm.effort,
    );

  return (
    <div className="phoenix-qa-config-view" aria-label="智能体配置">
      <div className="phoenix-qa-config-toolbar">
        <button type="button" className="phoenix-qa-tool" onClick={onBack}>
          返回对话
        </button>
        <span>智能体配置</span>
      </div>

      <div className="phoenix-qa-config">
        <div className="phoenix-qa-config-inner">
          <div className="phoenix-qa-config-list">
            {agents.length === 0 ? (
              <p className="phoenix-qa-empty">尚未添加智能体配置，请在下方新建。</p>
            ) : (
              agents.map((item) => (
                <div
                  key={item.id}
                  className={`phoenix-qa-agent-card${item.id === selectedAgentId ? ' active' : ''}`}
                >
                  <div className="phoenix-qa-agent-card-info">
                    <strong>{item.name}</strong>
                    <span>{formatAgentMeta(item.provider, item.model, item.effort)}</span>
                    <span className="phoenix-qa-agent-card-path">
                      {item.proxy ? `${item.commandPath} · 代理 ${item.proxy}` : item.commandPath}
                    </span>
                  </div>
                  <div className="phoenix-qa-agent-card-actions">
                    {item.id !== selectedAgentId && (
                      <button
                        type="button"
                        className="phoenix-qa-tool"
                        onClick={() => onSelectAgent(item.id)}
                      >
                        使用
                      </button>
                    )}
                    <button
                      type="button"
                      className="phoenix-qa-tool"
                      onClick={() => startEditAgent(item)}
                    >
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
                      删除
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="phoenix-qa-config-form">
            <label className="phoenix-qa-form-field">
              <span>配置名称</span>
              <input
                type="text"
                value={agentForm.name}
                placeholder="例如：主力智能体"
                onChange={(event) =>
                  setAgentForm((prev) => ({ ...prev, name: event.target.value }))
                }
              />
            </label>
            <label className="phoenix-qa-form-field">
              <span>ACP 启动命令与参数</span>
              <input
                type="text"
                value={agentForm.commandPath}
                placeholder="例如：C:/tools/agent.exe acp"
                onChange={(event) =>
                  setAgentForm((prev) => ({ ...prev, commandPath: event.target.value }))
                }
              />
            </label>
            <label className="phoenix-qa-form-field">
              <span>代理地址（可选，国内 Agent 留空）</span>
              <input
                type="text"
                value={agentForm.proxy}
                placeholder="例如：http://127.0.0.1:7897"
                onChange={(event) =>
                  setAgentForm((prev) => ({ ...prev, proxy: event.target.value }))
                }
              />
            </label>
            <div className="phoenix-qa-form-row">
              <div className="phoenix-qa-form-field">
                <label htmlFor="phoenix-qa-model-field">模型</label>
                <div className="phoenix-qa-model-row">
                  <select
                    id="phoenix-qa-model-field"
                    value={agentForm.model}
                    onChange={(event) =>
                      setAgentForm((prev) => ({
                        ...prev,
                        model: event.target.value,
                      }))
                    }
                  >
                    <option value="">{optionsProbed ? '默认模型' : '默认（探测后可选）'}</option>
                    {!hasCurrentModel && <option value={agentForm.model}>{agentForm.model}</option>}
                    {discoveredModels.map((item) => (
                      <option key={item.value} value={item.value}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="phoenix-qa-tool"
                    disabled={optionsLoading || !agentForm.commandPath.trim()}
                    onClick={() => {
                      void handleDiscoverOptions();
                    }}
                  >
                    {optionsLoading ? '探测中…' : '探测选项'}
                  </button>
                </div>
              </div>
              <label>
                <span>思考强度</span>
                <select
                  aria-label="思考强度"
                  value={agentForm.effort}
                  onChange={(event) =>
                    setAgentForm((prev) => ({ ...prev, effort: event.target.value }))
                  }
                >
                  <option value="">{optionsProbed ? '默认强度' : '默认（探测后可选）'}</option>
                  {!hasCurrentEffort && (
                    <option value={agentForm.effort}>{agentForm.effort}</option>
                  )}
                  {discoveredEfforts.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {agentError && (
              <p className="phoenix-qa-error" role="alert">
                {agentError}
              </p>
            )}
            <div className="phoenix-qa-form-actions">
              <button
                type="button"
                className="phoenix-qa-send"
                disabled={agentSaving}
                onClick={() => {
                  void handleSaveAgent();
                }}
              >
                {editingAgentId ? '保存修改' : '添加配置'}
              </button>
              {editingAgentId && (
                <button type="button" className="phoenix-qa-tool" onClick={resetAgentForm}>
                  取消编辑
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
