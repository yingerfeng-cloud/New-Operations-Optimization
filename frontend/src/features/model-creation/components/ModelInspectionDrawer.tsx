import { Button, Descriptions, Drawer, Empty, Progress, Tag, Tooltip } from 'antd';
import type { ModelDraft, ModelWorkspaceContext } from '../stores/modelCreationStore';
import type { DraftValidation } from '../utils/validateModelDraft';
import type { ModelCreationStepMeta } from './ModelCreationProgress';
import { modelValidationIssues, type ModelValidationIssue } from '../utils/workflowGuard';
import { modelBuildModeLabel, modelCheckProgress, modelCheckSectionLabels, modelCheckStatus, modelCheckStatusColor, modelCheckStatusLabel, modelProblemTypeLabel, modelTimeDimensionLabel } from '../utils/modelCheckPresentation';
import { activeDraftForBuilderMode } from '../utils/builderModeTransition';

export function ModelInspectionDrawer({ open, draft, workspace, validation, steps, tested, solverAvailable, solverStatusFailed = false, onClose, onNavigate }: {
  open: boolean; draft: ModelDraft; workspace: ModelWorkspaceContext; validation: DraftValidation; steps: ModelCreationStepMeta[]; tested: boolean; solverAvailable?: boolean; solverStatusFailed?: boolean;
  onClose: () => void; onNavigate: (issue: ModelValidationIssue) => void;
}) {
  const issues = modelValidationIssues(validation, steps);
  const sectionEntries = Object.entries(validation.sections);
  const progress = modelCheckProgress(Object.values(validation.sections));
  const components = activeDraftForBuilderMode(draft).components.filter(component => component.enabled !== false);
  const functionCount = new Set(components.map(component => component.function_asset_id || component.function_id).filter(Boolean)).size;
  const saved = Boolean(workspace.currentAssetId) && !workspace.dirty;
  const compatibilityPassed = modelCheckStatus(validation.sections.solver_compatibility) === 'passed';
  const solverReady = Boolean(validation.problemType) && compatibilityPassed && solverAvailable === true && !solverStatusFailed;
  const publishReady = saved && tested && validation.valid && solverReady;
  const solverCondition = !validation.problemType ? '求解器待问题类型确认' : !compatibilityPassed ? '求解器兼容性未通过' : solverStatusFailed ? '求解器状态检测失败' : solverAvailable === undefined ? '求解器状态待检测' : solverAvailable ? '求解器可用' : '求解器不可用';
  return <Drawer className="model-inspection-drawer" title="模型检查" open={open} onClose={onClose} size={480}>
    <section><h3>模型摘要</h3><Descriptions size="small" bordered column={2} items={[{ key: 'scene', label: '业务场景', children: draft.basic_info.scenario || '未选择' }, { key: 'mode', label: '建模模式', children: modelBuildModeLabel(draft.basic_info.builder_mode) }, { key: 'type', label: '问题类型', children: modelProblemTypeLabel(validation.problemType) }, { key: 'time', label: '时间维度', children: modelTimeDimensionLabel(draft.time_dimension) }, { key: 'solver', label: '求解器', children: validation.problemType ? draft.basic_info.solver || '待配置' : '待问题类型确认' }, { key: 'components', label: '组件', children: components.length }, { key: 'functions', label: '函数资产', children: functionCount }]} /></section>
    <section><h3>校验状态</h3><Progress percent={progress.percent} status={progress.failed ? 'exception' : validation.valid ? 'success' : 'normal'} />
      <p>已通过 {progress.passed} 项，待检查 {progress.pending} 项，不适用 {progress.notApplicable} 项</p>
      <div className="inspection-check-grid">{sectionEntries.map(([key, section]) => <Tooltip key={key} title={section.errors.join('；') || section.message}><div data-check-section={key}><span>{modelCheckSectionLabels[key] || '模型检查项'}</span><Tag color={modelCheckStatusColor(section)}>{section.errors.length ? `${section.errors.length} 项问题` : modelCheckStatusLabel(section)}</Tag></div></Tooltip>)}</div>
    </section>
    <section><h3>阻断问题</h3>{issues.length ? <div className="model-inspection-issues">{issues.map(issue => <article key={issue.code}><div><Tag>{issue.stepTitle}</Tag><strong>{issue.sectionLabel}</strong><Tag color={issue.precision === 'exact' ? 'blue' : 'default'}>{issue.precision === 'exact' ? '精确定位' : '章节定位'}</Tag>{issue.fieldCode && <code>{issue.fieldCode}</code>}</div><p>{issue.message}</p><small>{issue.fixHint}</small><Button type="link" onClick={() => onNavigate(issue)}>前往处理</Button></article>)}</div> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有阻断问题" />}</section>
    <section><h3>发布条件</h3><div className="publish-condition-list"><span>{saved ? '✓ 草稿已保存' : '○ 草稿待保存'}</span><span>{tested ? '✓ 当前版本已测试' : '○ 当前版本待测试'}</span><span>{validation.valid ? '✓ 校验通过' : progress.pending ? '○ 校验尚未完成' : '○ 校验未通过'}</span><span>{solverReady ? '✓' : '○'} {solverCondition}</span><strong>{publishReady ? '满足发布条件' : '暂不满足发布条件'}</strong></div></section>
  </Drawer>;
}
