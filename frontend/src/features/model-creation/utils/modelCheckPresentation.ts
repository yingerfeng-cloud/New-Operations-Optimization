import type { BuildMode } from '../../../types/model';
import type { TimeDimensionConfig } from '../stores/modelCreationStore';
import type { DraftValidationSection } from './validateModelDraft';

export const modelCheckSectionLabels: Record<string, string> = {
  basic_info: '基础信息',
  semantic_structure: '模型语义',
  time_dimension: '时间维度',
  component_dependencies: '组件依赖',
  parameter_bindings: '参数绑定',
  formula: '数学公式',
  runtime_parameters: '运行参数',
  problem_type: '问题类型',
  solver_compatibility: '求解器兼容性',
};

export function modelBuildModeLabel(mode: BuildMode) {
  return ({ generic_linear: '通用线性建模', component_based: '组件化建模', template_based: '模板建模', domain_builder: '领域建模' })[mode] || '待选择';
}

export function modelTimeDimensionLabel(config: TimeDimensionConfig) {
  if (!config.enabled || config.policy === 'not_applicable') return '非时序模型';
  if (config.policy === 'fixed') return '固定时段';
  if (config.policy === 'runtime_variable') return config.allowed_horizons?.length ? '候选时段切换' : '运行时自由调整';
  return '由输入数据推导';
}

export function modelProblemTypeLabel(problemType?: string) {
  return problemType === 'MINLP_RESERVED' ? 'MINLP（暂不支持）' : problemType || '待数学展开确认';
}

export function modelCheckStatus(section: DraftValidationSection) {
  return section.status || (section.valid ? 'passed' : 'failed');
}

export function modelCheckStatusLabel(section: DraftValidationSection) {
  return ({ passed: '通过', failed: '未通过', pending: '待检查', not_applicable: '不适用' })[modelCheckStatus(section)];
}

export function modelCheckStatusColor(section: DraftValidationSection) {
  return ({ passed: 'success', failed: 'error', pending: 'processing', not_applicable: 'default' })[modelCheckStatus(section)];
}

export function modelCheckProgress(sections: DraftValidationSection[]) {
  const applicable = sections.filter(section => modelCheckStatus(section) !== 'not_applicable');
  const passed = applicable.filter(section => modelCheckStatus(section) === 'passed').length;
  return {
    percent: applicable.length ? Math.round(passed / applicable.length * 100) : 0,
    passed,
    pending: applicable.filter(section => modelCheckStatus(section) === 'pending').length,
    failed: applicable.filter(section => modelCheckStatus(section) === 'failed').length,
    notApplicable: sections.length - applicable.length,
  };
}

export function modelSolveStrategyLabel(value: string) {
  return ({
    segment_binary: '分段二进制 MILP', binary_segment_milp: '分段二进制 MILP',
    convex_combination_lp: '分段二进制 MILP（兼容模式）', triangulated_milp_exact: '三角剖分精确 MILP',
    convex_hull_lp_approx: '凸包 LP 近似（非精确）', sos2: 'SOS2 相邻分段',
    piecewise_1d: '一维 PWL', piecewise_2d: '二维 PWL', mccormick_relaxation: 'McCormick 松弛',
    nlp_reserved: 'NLP 求解', display_only: '仅展示', qp: 'QP 求解',
  } as Record<string, string>)[value] || value;
}

export function modelNonlinearTypeLabel(value: string) {
  return ({ bilinear: '双线性', division: '变量除法', quadratic: '二次项', high_order_power: '高次幂', function_1d: '一维函数', function_2d: '二维函数', general_nonlinear_function: '一般非线性函数' } as Record<string, string>)[value] || value;
}

export function modelTestStatusLabel(value?: string) {
  return ({ passed: '通过', failed: '未通过', pending: '待检查', skipped: '未执行', not_applicable: '不适用', running: '运行中' } as Record<string, string>)[value || ''] || value || '待检查';
}

export function modelFormulaStatusLabel(value: string) {
  return ({ ready: '已配置', compile_valid: '已校验', stale: '需重新校验', error: '校验失败', compile_failed: '编译失败', unsupported: '暂不支持', draft: '待校验', syntax_valid: '待语义校验', semantic_valid: '待编译', preview_only: '仅预览', disabled: '已停用' } as Record<string, string>)[value] || '待校验';
}
