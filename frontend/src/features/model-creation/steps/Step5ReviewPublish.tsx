import { Alert, Button, Card, Checkbox, Collapse, Descriptions, Space, Tag, Typography, message } from 'antd';
import { ResizableTable as Table } from '../../../components/ResizableTable';
import { useEffect, useState } from 'react';
import type { ModelAsset } from '../../../types/model';
import type { SolveResult } from '../../../types/result';
import { MiqpGapInput } from '../../../components/MiqpGapInput';
import { QuadraticSolveStatus } from '../../result-center/QuadraticSolveStatus';
import type { ModelDraft } from '../stores/modelCreationStore';
import type { DraftValidation } from '../utils/validateModelDraft';
import { requestErrorMessage } from '../../../api/client';
import { JsonViewer } from '../../../components/JsonViewer';
import { analyzeDraftNonlinear } from '../utils/nonlinearDiagnostics';
import { getSolverStatus, type SolverStatusResponse } from '../../../api/solvers';
import { SolverRunSettings } from '../../../components/SolverRunSettings';
import { modelBuildModeLabel, modelCheckSectionLabels, modelCheckStatusColor, modelCheckStatusLabel, modelNonlinearTypeLabel, modelProblemTypeLabel, modelSolveStrategyLabel, modelTestStatusLabel } from '../utils/modelCheckPresentation';
import { activeDraftForBuilderMode } from '../utils/builderModeTransition';

const sectionFixStep: Record<string, number> = {
  basic_info: 0,
  semantic_structure: 1,
  time_dimension: 1,
  formula: 2,
  component_dependencies: 1,
  parameter_bindings: 1,
  runtime_parameters: 3,
  problem_type: 2,
  solver_compatibility: 4,
};

function statusOf(result: unknown) {
  const value = result as Record<string, unknown> | undefined;
  return modelTestStatusLabel(String(value?.status || value?.state || ''));
}

function pwl2dRiskRows(draft: ModelDraft) {
  return draft.components
    .filter(component => String(component.type || component.component_id) === 'function_mapping_2d_component')
    .filter(component => {
      const condition = component.enabled_when as Record<string, unknown> | undefined;
      if (!condition) return true;
      return draft.runtime_parameters[String(condition.parameter || '')] === condition.equals;
    })
    .map((component, index) => {
      const metadata = (component.metadata || {}) as Record<string, unknown>;
      const triangleCount = Number(metadata.triangle_count || 0);
      const indices = Array.isArray(component.indices) ? component.indices as Array<Record<string, unknown>> : [];
      const firstSet = String(indices[0]?.set || 'time');
      const setValues = draft.runtime_parameters[firstSet];
      const horizon = Array.isArray(setValues) ? setValues.length : Number(draft.runtime_parameters.horizon || 1);
      const stationCount = Array.isArray(draft.runtime_parameters.station) ? draft.runtime_parameters.station.length : 1;
      const expandedSize = Math.max(1, horizon || 1) * Math.max(1, stationCount) * Math.max(0, triangleCount || 0);
      return {
        key: `${String(component.function_asset_id || index)}_${index}`,
        function_asset_id: String(component.function_asset_id || '-'),
        triangle_count: triangleCount || '-',
        expanded_size: expandedSize || '-',
        solve_strategy: String(component.solve_strategy || '-'),
        risk: expandedSize > 4000 ? '超过阈值' : component.solve_strategy === 'triangulated_milp_exact' ? 'MILP 二进制变量风险' : '非精确/展示策略',
      };
    });
}

export function Step5ReviewPublish({
  draft,
  validation,
  onTest,
  savedTestResult,
  pending,
  testRevisionState = 'untested',
  onFixStep,
  solverStatus: solverStatusOverride,
  onChange,
}: {
  draft: ModelDraft;
  validation: DraftValidation;
  onTest: (mipGap?: number | null) => Promise<ModelAsset | unknown> | void;
  savedTestResult?: ModelAsset;
  pending?: boolean;
  testRevisionState?: 'untested' | 'current' | 'outdated';
  onFixStep?: (step: number) => void;
  solverStatus?: SolverStatusResponse;
  onChange?: (draft: ModelDraft) => void;
}) {
  draft = activeDraftForBuilderMode(draft);
  draft = { ...draft, components: draft.components.filter(component => component.enabled !== false) };
  const [completedTest, setCompletedTest] = useState<unknown>();
  const testResult = completedTest ?? savedTestResult;
  const [mipGapOverride, setMipGapOverride] = useState<number | null>();
  const [error, setError] = useState('');
  const [nlpRiskAcknowledged, setNlpRiskAcknowledged] = useState(false);
  const [solverStatus, setSolverStatus] = useState<SolverStatusResponse | undefined>(solverStatusOverride);
  const [solverStatusError, setSolverStatusError] = useState('');

  useEffect(() => {
    if (testRevisionState === 'outdated') setCompletedTest(undefined);
  }, [testRevisionState]);

  useEffect(() => {
    if (solverStatusOverride) {
      setSolverStatus(solverStatusOverride);
      return;
    }
    let active = true;
    getSolverStatus()
      .then(status => {
        if (active) setSolverStatus(status);
      })
      .catch(exc => {
        if (active) setSolverStatusError(exc instanceof Error ? exc.message : '求解器状态接口不可用');
      });
    return () => {
      active = false;
    };
  }, [solverStatusOverride]);

  const dryRun = (testResult as ModelAsset | undefined)?.dry_run_result;
  const diagnosis = ((dryRun as Record<string, unknown> | undefined)?.problem_type_diagnosis || draft.advanced.component_spec?.problem_type_diagnosis || draft.advanced.generic_spec?.problem_type_diagnosis || {}) as Record<string, unknown>;
  const inferredProblemType = validation.problemType;
  const isMiqp = inferredProblemType === 'MIQP';
  const configuredMipGap = draft.advanced.solver_config?.mip_gap;
  const mipGap = mipGapOverride === undefined && typeof configuredMipGap === 'number' ? configuredMipGap : mipGapOverride ?? null;
  const trialSolve = dryRun?.solver_check as SolveResult | undefined;
  const scipAvailable = solverStatus?.scip?.available === true;
  const recommendedSolver = !inferredProblemType ? '待问题类型确认' : isMiqp ? (scipAvailable ? 'SCIP' : 'SCIP 不可用或待检测') : inferredProblemType === 'NLP' ? 'Ipopt' : inferredProblemType === 'QP' ? (solverStatus?.highs?.qp_available ? 'HiGHS' : 'QP 接口不可用或待检测') : ['LP', 'MILP'].includes(inferredProblemType) ? 'HiGHS' : '暂不支持';
  const isNlp = inferredProblemType === 'NLP';
  const supportsNativeNlp = isNlp && draft.basic_info.solver.toLowerCase() === 'ipopt';
  const isMinlpReserved = inferredProblemType === 'MINLP_RESERVED';
  const ipoptAvailable = solverStatus?.ipopt?.available === true;
  const nlpStatusPending = isNlp && !solverStatus && !solverStatusError;
  const nlpBlockedByIpopt = isNlp && !ipoptAvailable;
  const nlpRequiresRiskAck = isNlp && ipoptAvailable;
  const functionAssetsUsed = (diagnosis.function_assets_used as unknown[] | undefined) || draft.components.filter(component => component.function_asset_id).map(component => ({ function_asset_id: component.function_asset_id, component: component.type || component.component_id, solve_strategy: component.solve_strategy }));
  const linearizationStrategy = (diagnosis.linearization_strategy as unknown[] | undefined) || [...new Set(draft.components.map(component => component.solve_strategy).filter(Boolean))];
  const pwl2dRows = pwl2dRiskRows(draft);
  const nonlinearReport = analyzeDraftNonlinear(draft);
  const hasLinearizedNonlinear = functionAssetsUsed.length > 0 || linearizationStrategy.length > 0 || pwl2dRiskRows(draft).length > 0;
  const pwl2dMilpCount = pwl2dRows.filter(row => row.solve_strategy === 'triangulated_milp_exact').length;
  const hasBlockingPwl2dScale = pwl2dRows.some(row => Number(row.expanded_size) > 4000);
  const hasBlockingNonlinear = nonlinearReport.blocking_items.some(item => !supportsNativeNlp || item.source?.startsWith('components['));
  const blockingReasons = Object.values(validation.sections).flatMap(section => section.errors || []);
  const publishBlocked = (isMiqp && !scipAvailable) || (inferredProblemType === 'QP' && !solverStatus?.highs?.qp_available) || !validation.valid || hasBlockingPwl2dScale || isMinlpReserved || nlpStatusPending || nlpBlockedByIpopt || (nlpRequiresRiskAck && !nlpRiskAcknowledged);
  const publishBlockReason = isMiqp && !scipAvailable ? (solverStatus?.scip?.message || '正在检测 SCIP / PySCIPOpt') : isMinlpReserved
    ? '当前模型被识别为 MINLP，平台当前未开放生产级 MINLP 求解。请改用 McCormick、1D/2D PWL 等线性化策略。'
    : nlpStatusPending
      ? '正在检测 Ipopt 状态'
      : nlpBlockedByIpopt
        ? '当前模型被识别为 NLP，但运行环境未检测到 Ipopt，无法执行真实 NLP 求解。请安装 Ipopt 或使用线性化策略。'
        : nlpRequiresRiskAck && !nlpRiskAcknowledged
          ? '请先确认 NLP 局部最优风险'
          : hasBlockingPwl2dScale
            ? '二维 PWL 展开规模超过阈值'
            : blockingReasons[0] || '存在未通过校验项';

  const runTest = async () => {
    setError('');
    try {
      const result = isMiqp && mipGapOverride !== undefined ? await onTest(mipGapOverride) : await onTest();
      if (result === undefined) return;
      setCompletedTest(result);
      message.success('测试运行完成');
    } catch (exc) {
      const text = requestErrorMessage(exc);
      setError(text);
      message.error(text);
    }
  };

  return (
    <>
      <Card title="模型校验" className="review-validation-section" data-section-key="validation">
      <Alert
        className="compact-step-note"
        showIcon
        type={validation.valid && !error ? 'success' : 'error'}
        title={error ? '后端测试未通过，不能发布' : validation.valid ? '本地检查通过，仍需后端测试确认' : '存在阻断项，不能发布'}
        description="本地检查用于发现配置问题；保存后需通过后端测试并核对结果，才可发布。"
      />
      {error && <Alert className="section-gap compact-step-note" showIcon type="error" title="发布前检查未通过" description={`请根据检查清单修复模型配置后重试。原始错误：${error}`} />}
      {testRevisionState === 'outdated' && (
        <Alert
          className="section-gap compact-step-note"
          showIcon
          type="warning"
          title="测试状态：已失效"
          description="模型在上次测试通过后发生了修改，请重新保存并测试后再发布。"
        />
      )}
      <div className="validation-list section-gap">
        {Object.entries(validation.sections).map(([name, result]) => (
          <div className="validation-row" key={name}>
            <div>
              <Typography.Text strong>{modelCheckSectionLabels[name] || '模型检查项'}</Typography.Text>
              <Typography.Text type="secondary">{result.errors.join('；') || result.message || (result.valid ? '无问题' : '待检查')}</Typography.Text>
              {!result.valid && <Typography.Text type="secondary">修复建议：返回对应步骤补齐缺失配置，再重新校验。</Typography.Text>}
            </div>
            <Space>
              <Tag color={modelCheckStatusColor(result)}>{modelCheckStatusLabel(result)}</Tag>
              {!result.valid && onFixStep && <Button size="small" onClick={() => onFixStep(sectionFixStep[name] ?? 0)}>去修复</Button>}
            </Space>
          </div>
        ))}
      </div>
      </Card>
      <Card title="发布信息" className="section-gap" data-section-key="publish-info">
        <Descriptions size="small" column={{ xs: 1, sm: 2, xl: 4 }} items={[
          { key: 'name', label: '模型名称', children: draft.basic_info.name },
          { key: 'code', label: '模型编码', children: draft.basic_info.model_code },
          { key: 'scenario', label: '业务场景', children: draft.basic_info.scenario },
          { key: 'mode', label: '建模模式', children: modelBuildModeLabel(draft.basic_info.builder_mode) },
          { key: 'inferred', label: '诊断问题类型', children: modelProblemTypeLabel(inferredProblemType) },
          { key: 'recommended', label: '推荐求解器', children: recommendedSolver },
          { key: 'functions', label: '函数资产数量', children: functionAssetsUsed.length },
          { key: 'linearization', label: '线性化策略', children: linearizationStrategy.length ? linearizationStrategy.map(item => <Tag key={String(item)}>{modelSolveStrategyLabel(String(item))}</Tag>) : '-' },
        ]} />
      </Card>
      <Card title="模型求解路径" className="section-gap" data-section-key="compatibility">
        <Descriptions size="small" column={2} items={[
          { key: 'path', label: '当前路径', children: !inferredProblemType ? '待数学展开确认' : isMinlpReserved ? 'MINLP（暂不支持）' : isNlp ? '原生 NLP 模型' : inferredProblemType === 'QP' ? '原生连续凸 QP · Pyomo highs' : isMiqp ? '凸 MIQP · SCIP' : hasLinearizedNonlinear ? 'PWL / McCormick 线性化模型' : '线性 / 混合整数线性模型' },
          { key: 'solver', label: '配置求解器', children: inferredProblemType ? draft.basic_info.solver || '待配置' : '待问题类型确认' },
          { key: 'description', label: '说明', span: 2, children: !inferredProblemType ? '请先完成模型语义、数学展开和公式检查，再确认求解路径。' : isMinlpReserved ? '当前模型包含整数变量和非线性表达式，平台当前未开放生产级 MINLP 求解。建议改用一维或二维 PWL 或 McCormick 线性化。' : isNlp ? '当前问题类型：NLP；求解方式：原生非线性求解；风险：可能为局部最优，依赖初值、变量上下界和模型尺度。' : inferredProblemType === 'QP' ? '原生连续凸 QP · Pyomo highs' : isMiqp ? '保留整数变量和线性约束，SCIP 等价改写目标，结果按原二次式复算。' : hasLinearizedNonlinear ? '当前模型包含非线性物理关系，但已通过一维 PWL、二维 PWL 或 McCormick 转换为 LP/MILP。' : `当前问题类型：${inferredProblemType}，推荐使用 HiGHS。` },
        ]} />
      </Card>
      {isMiqp && <Alert className="section-gap" showIcon type={scipAvailable ? 'info' : 'warning'}
        title={scipAvailable ? '整数二次求解器 SCIP 可用' : '整数二次求解器暂不可用'}
        description={scipAvailable ? undefined : solverStatus?.scip?.message || '正在检测 PySCIPOpt'}
        action={scipAvailable && onChange && draft.basic_info.solver.toLowerCase() !== 'scip' &&
          <Button onClick={() => onChange({ ...draft, basic_info: { ...draft.basic_info, solver: 'SCIP' } })}>使用 SCIP</Button>} />}
      {isNlp && ipoptAvailable && (
        <Alert
          className="section-gap model-interactive-alert"
          type="warning"
          showIcon
          title="当前模型被识别为 NLP，将使用 Ipopt 求解。"
          description={(
            <Space orientation="vertical">
              <Typography.Text>Ipopt 通常返回局部最优结果，结果依赖初值、变量上下界和模型缩放。请确认你理解该风险。</Typography.Text>
              <Checkbox checked={nlpRiskAcknowledged} onChange={event => setNlpRiskAcknowledged(event.target.checked)}>我理解 NLP 局部最优风险</Checkbox>
            </Space>
          )}
        />
      )}
      {isNlp && (
        <Card title="NLP 发布检查" className="section-gap">
          <Descriptions size="small" column={3} items={[
            { key: 'ipopt', label: 'Ipopt 是否可用', children: ipoptAvailable ? '是' : '否' },
            { key: 'integer', label: '是否包含整数变量', children: diagnosis.has_integer_variables || isMinlpReserved ? '是' : '否' },
            { key: 'expr', label: '非线性表达式数量', children: nonlinearReport.count },
            { key: 'bounds', label: '变量上下界完整性', children: typeof diagnosis.variable_bounds_complete === 'boolean' ? diagnosis.variable_bounds_complete ? '完整' : '不完整' : '请以试运行为准' },
            { key: 'initial', label: '变量初值情况', children: typeof diagnosis.initial_values_complete === 'boolean' ? diagnosis.initial_values_complete ? '完整' : '不完整' : '建议提供合理初值' },
            { key: 'local', label: '局部最优风险', children: '存在' },
            { key: 'scale', label: '模型尺度风险', children: nonlinearReport.count > 20 ? '需关注' : '低' },
            { key: 'supported', label: '求解器是否支持', children: isNlp && ipoptAvailable ? '支持连续变量 NLP' : '当前不可用' },
          ]} />
        </Card>
      )}
      {isNlp && !ipoptAvailable && (
        <Alert
          className="section-gap compact-step-note"
          type="error"
          showIcon
          title={nlpStatusPending ? '正在检测 Ipopt 状态' : 'NLP 发布被阻断'}
          description={nlpStatusPending ? '请等待 /api/solvers/status 返回 Ipopt 状态。' : (solverStatus?.ipopt?.message || '当前模型被识别为 NLP，但运行环境未检测到 Ipopt，无法执行真实 NLP 求解。请安装 Ipopt 或使用线性化策略。')}
        />
      )}
      {isMinlpReserved && (
        <Alert
          className="section-gap compact-step-note"
          type="error"
          showIcon
          title="MINLP 发布被阻断"
          description="当前模型被识别为 MINLP，平台当前未开放生产级 MINLP 求解。请改用 McCormick、1D/2D PWL 等线性化策略。"
        />
      )}
      {pwl2dRows.length > 0 && (
        <Card title="二维 PWL 风险诊断" className="section-gap">
          <Alert
            className="compact-step-note"
            showIcon
            type={hasBlockingPwl2dScale ? 'error' : 'warning'}
            title={hasBlockingPwl2dScale ? '二维分段线性函数规模过大' : '二维分段线性函数会提升 MILP 复杂度'}
            description="三角剖分精确 MILP 策略会为每个索引点和三角形引入二进制选择变量。默认展开规模阈值为 4000。"
          />
          <Descriptions className="section-gap" size="small" column={3} items={[
            { key: 'count', label: '二维函数组件数量', children: pwl2dRows.length },
            { key: 'milp', label: '精确 MILP 组件数量', children: pwl2dMilpCount },
            { key: 'threshold', label: '默认展开阈值', children: '4000' },
          ]} />
          <Table
            size="small"
            pagination={false}
            rowKey="key"
            dataSource={pwl2dRows}
            columns={[
              { title: '函数资产编号', dataIndex: 'function_asset_id' },
              { title: '三角形数量', dataIndex: 'triangle_count' },
              { title: '展开规模估算', dataIndex: 'expanded_size' },
              { title: '求解策略', dataIndex: 'solve_strategy', render: modelSolveStrategyLabel },
              { title: '风险', dataIndex: 'risk' },
            ]}
          />
        </Card>
      )}
      <Card title="非线性诊断" className="section-gap">
        <Descriptions size="small" column={4} items={[
          { key: 'count', label: '非线性关系数量', children: nonlinearReport.count },
          { key: 'converted', label: '已转换', children: nonlinearReport.relationships.filter(item => item.converted).length },
          { key: 'blocking', label: '阻断项', children: nonlinearReport.blocking_items.length },
          { key: 'solver', label: '当前求解器', children: draft.basic_info.solver || 'HiGHS' },
        ]} />
        {hasBlockingNonlinear && <Alert className="section-gap compact-step-note" type="error" showIcon title="存在未转换非线性，已阻断发布" description={nonlinearReport.blocking_items[0]?.message} />}
        {nonlinearReport.count > 0 ? (
          <Table
            className="section-gap"
            size="small"
            pagination={false}
            rowKey={row => `${row.source}-${row.nonlinear_type}-${row.expression}`}
            dataSource={nonlinearReport.relationships}
            columns={[
              { title: '类型', dataIndex: 'nonlinear_type', render: modelNonlinearTypeLabel },
              { title: '变量', render: (_, row) => row.involved_variables.join(', ') || '-' },
              { title: '是否已转换', render: (_, row) => row.converted ? <Tag color="green">已转换</Tag> : <Tag color={row.blocking ? 'red' : 'orange'}>未转换</Tag> },
              { title: '求解器支持', render: (_, row) => row.quadratic_objective && (isMiqp || inferredProblemType === 'QP') ? <Tag color="blue">按绑定参数校验曲率</Tag> : row.supported_by_current_solver || supportsNativeNlp && ['bilinear', 'division', 'quadratic', 'high_order_power', 'general_nonlinear_function'].includes(row.nonlinear_type) ? <Tag color="green">支持</Tag> : <Tag color="red">不支持</Tag> },
              { title: '推荐策略', render: (_, row) => row.recommended_strategy.map(item => <Tag key={item}>{modelSolveStrategyLabel(item)}</Tag>) },
              { title: '提示', dataIndex: 'message' },
            ]}
          />
        ) : <Typography.Text type="secondary">未发现非线性关系</Typography.Text>}
      </Card>
      <Collapse
        className="section-gap"
        items={[{
          key: 'publish-debug',
          label: '高级调试',
          children: (
            <Card title="试运行与发布内容预览">
              <Descriptions size="small" column={4} items={[
                { key: 'mode', label: '建模模式', children: modelBuildModeLabel(draft.basic_info.builder_mode) },
                { key: 'solver', label: '求解器', children: draft.basic_info.solver },
                { key: 'generic', label: '通用模型结构', children: draft.advanced.generic_spec ? <Tag color="green">已生成</Tag> : <Tag color="orange">未生成</Tag> },
                { key: 'params', label: '运行参数', children: Object.keys(draft.runtime_parameters).length },
              ]} />
              <JsonViewer value={draft} />
            </Card>
          ),
        }]}
      />
      <Card title="测试运行" className="section-gap review-test-section" data-section-key="test">
        <Typography.Paragraph type="secondary">保存当前配置后执行后端测试，检查模型结构与求解结果。</Typography.Paragraph>
        {isMiqp && <div className="section-gap-tight">
          <MiqpGapInput value={mipGap} onChange={setMipGapOverride} disabled={pending} />
        </div>}
        {onChange && <SolverRunSettings value={draft.advanced.solver_config} disabled={pending} onChange={solver_config => onChange({ ...draft, advanced: { ...draft.advanced, solver_config } })} />}
        <Space className="review-test-actions" wrap>
          <Button data-testid="model-test-run-button" onClick={runTest} disabled={publishBlocked || pending} loading={pending}>测试运行</Button>
          {publishBlocked && <Typography.Text type="secondary">不可发布原因：{publishBlockReason}</Typography.Text>}
        </Space>
      {Boolean(testResult) && (
        <Card title="测试运行结果" className="section-gap">
          <Descriptions size="small" column={3} items={[
            { key: 'status', label: '模型状态', children: (testResult as ModelAsset).status === 'trial' ? '试运行' : (testResult as ModelAsset).status || '-' },
            { key: 'structure', label: '结构校验', children: statusOf((dryRun as Record<string, unknown> | undefined)?.structure_check) },
            { key: 'solver', label: '求解器试运行', children: statusOf(trialSolve) },
          ]} />
          <QuadraticSolveStatus result={trialSolve} />
          <JsonViewer value={testResult} />
        </Card>
      )}
      </Card>
      <Card title="发布操作" className="section-gap" data-section-key="publish">
        <Typography.Paragraph>
          {publishBlocked ? publishBlockReason : error ? '后端测试未通过，请修复后重新测试。' : testRevisionState === 'current' ? '当前版本已完成后端测试，请核对测试结果后发布。' : testRevisionState === 'outdated' ? '模型已修改，请重新保存并测试当前版本。' : '本地检查已通过，请先完成当前版本的后端测试。'}
        </Typography.Paragraph>
        <Typography.Text type="secondary">通过检查和测试后，使用底部操作栏的“发布模型”完成发布。</Typography.Text>
      </Card>
    </>
  );
}
