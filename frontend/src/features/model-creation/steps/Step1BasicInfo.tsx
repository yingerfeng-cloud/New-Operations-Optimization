import { Alert, Card, Col, Collapse, Descriptions, Form, Input, Modal, Radio, Row, Select, Space, Tag, Typography } from 'antd';
import { CheckCircleFilled, InfoCircleFilled } from '@ant-design/icons';
import type { ModelTemplate } from '../../../types/template';
import type { ModelAsset } from '../../../types/model';
import type { ModelDraft, ModelWorkspaceContext } from '../stores/modelCreationStore';
import type { ScenarioCatalogItem } from '../../../types/scenario';
import { transitionBuilderMode } from '../utils/builderModeTransition';
import { validateModelDraft } from '../utils/validateModelDraft';
import { modelBuildModeLabel, modelProblemTypeLabel } from '../utils/modelCheckPresentation';

export function Step1BasicInfo({
  draft,
  workspace,
  sourceAsset,
  templates,
  scenarios,
  onChange,
  onScenario,
  onTemplate,
  onModeChange,
  disabledScenarios = [],
}: {
  draft: ModelDraft;
  workspace: ModelWorkspaceContext;
  sourceAsset?: ModelAsset;
  templates: ModelTemplate[];
  scenarios?: ScenarioCatalogItem[];
  onChange: (d: ModelDraft) => void;
  onScenario: (scenarioId: string) => void;
  onTemplate: (code: string) => void;
  onModeChange: (mode: 'new' | 'template') => void;
  disabledScenarios?: Array<{ code: string; label: string }>;
}) {
  const [modal, modalContextHolder] = Modal.useModal();
  const b = draft.basic_info;
  const scenarioOptions = scenarios ?? [];
  const disabledScenario = disabledScenarios.find(item => item.code === b.scenario_id || item.label === b.scenario);
  const assetScenarioMissing = Boolean(b.scenario) && !scenarioOptions.some(item => item.id === b.scenario_id || item.name === b.scenario);
  const selectOptions = [
    ...scenarioOptions.map(item => ({ value: item.id, label: item.name })),
    ...(assetScenarioMissing ? [{ value: b.scenario_id || b.scenario, label: `${b.scenario}${disabledScenario ? '（已停用）' : '（历史/自定义场景）'}` }] : []),
  ];
  const set = (p: Partial<typeof b>) => onChange({ ...draft, basic_info: { ...b, ...p } });
  const changeBuilderMode = (nextMode: typeof b.builder_mode, extraBasicInfo: Partial<typeof b> = {}) => {
    const apply = () => {
      const transitioned = transitionBuilderMode(draft, nextMode);
      onChange({
        ...transitioned,
        basic_info: { ...transitioned.basic_info, ...extraBasicInfo },
      });
    };
    if (b.builder_mode === 'component_based' && nextMode === 'generic_linear' && draft.components.length) {
      modal.confirm({
        title: '切换为通用线性建模？',
        content: `当前已选择 ${draft.components.length} 个组件。切换后这些组件将不再参与当前模型，配置会暂存，切回组件化建模时可恢复。`,
        okText: '确认切换',
        cancelText: '取消',
        onOk: apply,
      });
      return;
    }
    apply();
  };
  const objectiveCount = draft.formulas.filter(formula => formula.kind === 'objective' && (formula.solve_participation || 'solve_active') === 'solve_active').length;
  const inferredProblemType = validateModelDraft(draft).problemType;
  const isAssetMode = workspace.mode === 'edit' || workspace.mode === 'clone' || workspace.mode === 'version';
  const isTemplateMode = workspace.mode === 'template';
  const hasLoadedTemplate = isTemplateMode && Boolean(workspace.templateCode);
  const creationSummary = isTemplateMode
    ? hasLoadedTemplate
      ? { title: '模型模板已加载', description: '已同步集合、参数、变量、组件、公式、时间维度及运行参数' }
      : { title: '请选择模型模板', description: '选择后载入模板的模型定义，再按需修改。' }
    : { title: '空白模型', description: '从空白结构开始，按需配置模型语义、公式和运行参数。' };

  return (
    <>
      {modalContextHolder}
      <Form layout="vertical">
        <Row gutter={[16, 16]}>
          <Col xs={24} lg={8}>
            <Card title="创建方式" className="model-step-block" data-section-key="creation">
              <Radio.Group
                className="creation-mode-group"
                role="radiogroup"
                aria-label="创建方式"
                value={isTemplateMode ? 'template' : 'blank'}
                onChange={event => {
                  onModeChange(event.target.value === 'template' ? 'template' : 'new');
                }}
                disabled={isAssetMode}
                options={[
                  { value: 'blank', label: '空白创建' },
                  { value: 'template', label: '从模板创建' },
                ]}
              />
              {isTemplateMode && (
                <Form.Item label="模型模板" layout="horizontal" className="section-gap creation-template-field">
                  <Select aria-label="模型模板" allowClear showSearch filterOption={(input, option) => `${option?.label || ''} ${option?.value || ''}`.toLowerCase().includes(input.toLowerCase())} value={workspace.templateCode ?? null} placeholder="请选择模型模板" options={templates.map(t => ({ value: t.code, label: t.name }))} onChange={value => onTemplate(value || '')} />
                </Form.Item>
              )}
            </Card>
          </Col>
          <Col xs={24} lg={8}>
            <Card title="模型定位" className="model-step-block" data-section-key="scenario">
              <Form.Item label="业务场景" required>
                <Select data-testid="scenario-select" aria-label="当前场景" showSearch optionFilterProp="label" disabled={isAssetMode || scenarioOptions.length === 0} value={b.scenario_id ?? null} placeholder="未选择" options={selectOptions} onChange={onScenario} />
              </Form.Item>
              {scenarioOptions.length === 0 && !isAssetMode && <Alert className="compact-step-note" showIcon type="warning" title="当前没有可用业务场景" description="系统配置未启用任何业务场景；不会回退到静态场景目录。" />}
              <Form.Item label="建模骨架">
                <Select
                  value={b.modeling_skeleton || 'dispatch_optimization'}
                  options={[
                    { label: '调度优化', value: 'dispatch_optimization' },
                    { label: '容量配置', value: 'capacity_planning' },
                    { label: '状态递推', value: 'state_transition' },
                    { label: '网络流', value: 'network_flow' },
                    { label: '排程', value: 'scheduling' },
                    { label: '资源分配', value: 'resource_allocation' },
                  ]}
                  onChange={value => changeBuilderMode('component_based', { modeling_skeleton: value })}
                />
              </Form.Item>
              <Form.Item label="建模模式" data-section-key="mode">
                <Select
                  data-testid="builder-mode-select"
                  aria-label="建模模式"
                  value={b.builder_mode}
                  options={(['generic_linear', 'component_based', 'template_based'] as const).map(value => ({ value, label: modelBuildModeLabel(value) }))}
                  onChange={value => changeBuilderMode(value)}
                />
              </Form.Item>
            </Card>
          </Col>
          <Col xs={24} lg={8}>
            <Card title="模型信息" className="model-step-block" data-section-key="model">
              {isAssetMode && sourceAsset && (
                <Descriptions size="small" column={1} className="workspace-source-summary">
                  <Descriptions.Item label={workspace.mode === 'edit' ? '正在编辑' : '来源模型'}>{sourceAsset.name}</Descriptions.Item>
                  <Descriptions.Item label="当前版本">{sourceAsset.version}</Descriptions.Item>
                  <Descriptions.Item label="状态">{sourceAsset.status}</Descriptions.Item>
                </Descriptions>
              )}
              <Form.Item label="模型名称" required data-field-code="name">
                <Input value={b.name} onChange={e => set({ name: e.target.value })} />
              </Form.Item>
              <Form.Item label="模型说明">
                <Input.TextArea
                  rows={3}
                  value={draft.advanced.description || ''}
                  onChange={e => onChange({ ...draft, advanced: { ...draft.advanced, description: e.target.value } })}
                />
              </Form.Item>
              <Collapse
                items={[{
                  key: 'advanced-code',
                  label: '高级编辑：模型编码',
                  children: <Form.Item label="模型编码" required data-field-code="model_code"><Input value={b.model_code} onChange={e => set({ model_code: e.target.value })} /></Form.Item>,
                }]}
              />
            </Card>
          </Col>
        </Row>
      </Form>

      <Card title="模型摘要" className="section-gap model-compact-card">
        {isAssetMode && sourceAsset ? (
          <div className="model-summary-details">
            <dl className="model-summary-facts">
              <div><dt>问题类型</dt><dd>{modelProblemTypeLabel(inferredProblemType)}</dd></div>
              <div><dt>建模模式</dt><dd>{modelBuildModeLabel(b.builder_mode)}</dd></div>
            </dl>
            <dl className="model-summary-counts">
              <div><dt>集合</dt><dd>{draft.semantic.sets.length}</dd></div>
              <div><dt>组件</dt><dd>{draft.components.length}</dd></div>
              <div><dt>公式</dt><dd>{draft.formulas.length}</dd></div>
            </dl>
          </div>
        ) : (
          <div className={`model-inline-notice ${hasLoadedTemplate ? 'model-inline-notice-success' : ''}`} role="status">
            {hasLoadedTemplate ? <CheckCircleFilled /> : <InfoCircleFilled />}
            <strong>{creationSummary.title}</strong>
            <span>{creationSummary.description}</span>
          </div>
        )}
      </Card>

      <Card title="当前选择摘要" className="section-gap">
        <Space wrap>
          <Tag color="blue">{b.scenario || '业务场景未选择'}</Tag>
          <Tag color={workspace.mode === 'new' ? 'gold' : 'green'}>{{ new: '空白创建', template: '从模板创建', edit: '编辑模型', clone: '克隆模型', version: '新建版本' }[workspace.mode]}</Tag>
          <Tag>{modelBuildModeLabel(b.builder_mode)}</Tag>
          <Typography.Text type="secondary">编码由系统自动生成，必要时可在高级编辑中调整。</Typography.Text>
        </Space>
      </Card>

      <Card className="section-gap model-compact-card" title="目标策略" data-section-key="objective">
        <div className="model-strategy-compact-grid">
          <div className="model-strategy-status">
            <InfoCircleFilled />
            <div><strong>问题类型</strong><span>{inferredProblemType ? `${modelProblemTypeLabel(inferredProblemType)} · 根据当前模型定义推断` : '待数学展开确认'}</span></div>
            <Tag color={inferredProblemType ? 'blue' : 'default'}>{inferredProblemType ? `配置 · ${b.solver || '待配置'}` : '求解器待问题类型确认'}</Tag>
          </div>
        {objectiveCount > 0 ? (
          <div className="model-objective-status model-objective-status-ready">
            <CheckCircleFilled />
            <div><strong>{objectiveCount} 个目标函数</strong><span>已配置目标策略，可在“数学展开”步骤继续维护</span></div>
          </div>
        ) : (
          <div className="model-objective-status">
            <span className="model-objective-status-mark">!</span>
            <div><strong>暂未配置目标函数</strong><span>请在“数学展开”步骤定义成本、收益或多目标策略</span></div>
          </div>
        )}
        </div>
      </Card>
    </>
  );
}
