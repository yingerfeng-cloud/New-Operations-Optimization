import type { ModelDraft } from '../stores/modelCreationStore';
import { validateFormulaDef } from '../../formula-editor/formulaValidator';
import { getComponentBindingRows, getMissingBindingRows, hasBindingValue } from './bindingValidation';
import { analyzeDraftNonlinear } from './nonlinearDiagnostics';
import { systemTimeFieldCodes, validateDraftTimeDimension } from './timeDimensionDraft';
import { dimensionFieldConflict, extractDimensions } from './modelDimensions';
import { activeDraftForBuilderMode } from './builderModeTransition';
import { componentDependencyErrors } from '../../../utils/componentDependencies';
import { inferModelProblemType, nativeBuilderType, type ModelProblemType } from './inferModelProblemType';

export interface DraftValidationSection {
  valid: boolean;
  status?: 'passed' | 'failed' | 'pending' | 'not_applicable';
  errors: string[];
  warnings?: string[];
  message?: string;
}

export interface DraftValidation { valid: boolean; problemType?: ModelProblemType; sections: Record<string, DraftValidationSection> }

function checkedSection(errors: string[], status: DraftValidationSection['status'] = 'passed', message?: string): DraftValidationSection {
  const resolvedStatus = errors.length ? 'failed' : status;
  return { valid: resolvedStatus === 'passed' || resolvedStatus === 'not_applicable', status: resolvedStatus, errors, message };
}

function componentId(component: Record<string, unknown>) {
  return String(component.type || component.component_id || component.code || component.name || '');
}

function dependencyErrors(draft: ModelDraft) {
  return draft.basic_info.builder_mode === 'component_based'
    ? componentDependencyErrors(draft.components)
    : [];
}

function parameterBindingErrors(draft: ModelDraft) {
  return draft.components.flatMap((component, componentIndex) => component.enabled === false
    ? []
    : getMissingBindingRows(component)
      .map(row => `组件 ${componentId(component) || componentIndex + 1} 参数绑定 ${row.code} 缺失`));
}

function runtimeParameterErrors(draft: ModelDraft) {
  const systemFields = systemTimeFieldCodes(draft.time_dimension);
  return draft.semantic.parameters
    .filter(parameter => !systemFields.has(parameter.code))
    .filter(parameter => (parameter.sourceType || parameter.source_type || 'runtime') === 'runtime')
    .filter(parameter => parameter.required !== false)
    .filter(parameter => !hasBindingValue(draft.runtime_parameters[parameter.code]) && !hasBindingValue(parameter.defaultValue ?? parameter.default_value ?? parameter.default))
    .map(parameter => `运行参数 ${parameter.name || parameter.code} ${parameter.code} 缺少必填值`);
}

function functionMappingErrors(draft: ModelDraft) {
  return draft.components.filter(component => component.enabled !== false).flatMap(component => {
    const id = componentId(component);
    const is2d = id === 'function_mapping_2d_component';
    if (!is2d && id !== 'function_mapping_component' && id !== 'piecewise_linear_curve') return [];
    const errors: string[] = [];
    if (!component.function_asset_id) errors.push(is2d ? '二维函数资产未绑定' : '一维函数资产未绑定');
    if (!component.x) errors.push(`${is2d ? '二维函数' : '一维函数'}输入 x 未绑定`);
    if (!component.y) errors.push(`${is2d ? '二维函数' : '一维函数'}输出 y 未绑定`);
    if (is2d && !component.z) errors.push('二维函数输出 z 未绑定');
    if (component.solve_strategy === 'display_only') errors.push('仅展示策略不能作为发布求解组件');
    if (is2d && component.solve_strategy === 'triangulated_milp_exact') {
      const metadata = (component.metadata || {}) as Record<string, unknown>;
      const triangleCount = Number(metadata.triangle_count || 0);
      const indices = Array.isArray(component.indices) ? component.indices as Array<Record<string, unknown>> : [];
      const firstSet = String(indices[0]?.set || '');
      const timeCount = firstSet ? draft.runtime_parameters[firstSet] : undefined;
      const expandCount = Array.isArray(timeCount) ? timeCount.length * triangleCount : triangleCount;
      if (expandCount > 4000) errors.push(`二维 PWL 展开规模较大：${expandCount} 个三角形选择变量，请缩减点数或调度周期`);
    }
    return errors.map(error => `${id}: ${error}`);
  });
}

function problemTypeErrors(draft: ModelDraft) {
  const nonlinear = analyzeDraftNonlinear(draft);
  const blocking = draft.basic_info.solver.toLowerCase() === 'ipopt'
    ? nonlinear.blocking_items.filter(item => item.source?.startsWith('components['))
    : nonlinear.blocking_items;
  return [...functionMappingErrors(draft), ...blocking.map(item => item.message)];
}

function solverCompatibilityErrors(draft: ModelDraft, problemType: ModelProblemType) {
  const solver = draft.basic_info.solver;
  const capabilities: Record<string, ModelProblemType[]> = { highs: ['LP', 'MILP', 'QP'], ipopt: ['NLP'], scip: ['MIQP'] };
  const supported = capabilities[solver.toLowerCase()];
  if (!solver) return ['尚未配置求解器'];
  if (!supported) return [`求解器 ${solver} 暂未声明兼容`];
  return supported.includes(problemType) ? [] : [`求解器 ${solver} 不支持当前问题类型 ${problemType === 'MINLP_RESERVED' ? 'MINLP' : problemType}`];
}

function semanticIdentityErrors(draft: ModelDraft) {
  const errors: string[] = [];
  const groups = [
    ['集合', draft.semantic.sets],
    ['参数', draft.semantic.parameters],
    ['变量', draft.semantic.variables],
  ] as const;
  groups.forEach(([label, rows]) => {
    const codes = new Set<string>();
    rows.forEach((row, index) => {
      const code = String(row.code || '').trim();
      const name = String(row.name || '').trim();
      if (!code) errors.push(`${label}第 ${index + 1} 项编码必填`);
      if (!name) errors.push(`${label} ${code || `第 ${index + 1} 项`}名称必填（用于模型解释）`);
      if (code && codes.has(code)) errors.push(`${label}编码重复：${code}`);
      if (code) codes.add(code);
    });
  });
  return errors;
}

export function validateModelDraft(sourceDraft: ModelDraft): DraftValidation {
  const d = activeDraftForBuilderMode(sourceDraft);
  const basicInfoErrors: string[] = [];
  if (!d.basic_info.name.trim()) basicInfoErrors.push('模型名称必填');
  if (!d.basic_info.model_code.trim()) basicInfoErrors.push('模型编码必填');
  if (!d.basic_info.scenario.trim()) basicInfoErrors.push('业务场景必填');

  const semanticStructureErrors: string[] = [];
  semanticStructureErrors.push(...semanticIdentityErrors(d));
  if (!d.semantic.sets.length && (d.semantic.parameters.some(item => extractDimensions(item as unknown as Record<string, unknown>).length) || d.semantic.variables.some(item => extractDimensions(item as unknown as Record<string, unknown>).length))) semanticStructureErrors.push('存在有维度参数或变量时至少需要一个集合');
  [...d.semantic.parameters, ...d.semantic.variables].forEach(item => {
    if (dimensionFieldConflict(item as unknown as Record<string, unknown>)) semanticStructureErrors.push(`${item.code} 的维度字段定义不一致`);
  });
  if (!d.semantic.variables.length && d.basic_info.builder_mode === 'generic_linear') semanticStructureErrors.push('通用线性建模至少需要一个变量');

  const checkedFormulas = d.formulas.filter(formula => formula.solve_participation !== 'disabled');
  const formulaErrors = checkedFormulas.filter(f => f.solve_participation !== 'preview_only').flatMap(f => validateFormulaDef(f).errors.map(e => `${f.name || f.formula_id || '未命名公式'}: ${e}`));
  const formulaCodes = new Set<string>();
  const formulaNames = new Set<string>();
  checkedFormulas.forEach((formula, index) => {
    const code = String(formula.formula_id || '').trim();
    const name = String(formula.name || '').trim();
    const requiresUniqueName = formula.solve_participation !== 'preview_only';
    if (!code) formulaErrors.push(`第 ${index + 1} 个公式编码必填`);
    if (!name) formulaErrors.push(`公式 ${code || `第 ${index + 1} 项`}名称必填（用于模型解释）`);
    if (code && formulaCodes.has(code)) formulaErrors.push(`公式编码必须唯一：${code}`);
    if (requiresUniqueName && name && formulaNames.has(name)) formulaErrors.push(`公式名称必须唯一：${name}`);
    if (code) formulaCodes.add(code);
    if (requiresUniqueName && name) formulaNames.add(name);
    if ((formula.solve_participation || 'solve_active') === 'solve_active' && !['ready', 'compile_valid'].includes(formula.compile_status)) {
      formulaErrors.push(`公式 ${name || code || index + 1} 尚未完成有效编译，请重新校验`);
    }
  });
  const activeObjectives = d.formulas.filter(f => f.kind === 'objective' && (f.solve_participation || 'solve_active') === 'solve_active');
  const objectiveMode = d.objective?.mode || (d.objective?.type === 'weighted_sum' ? 'weighted_sum' : 'single');
  if (d.basic_info.builder_mode === 'generic_linear' && !activeObjectives.length) formulaErrors.push('通用线性建模至少需要一个参与求解的目标公式');
  if (d.basic_info.builder_mode === 'generic_linear' && objectiveMode === 'single' && activeObjectives.length !== 1) formulaErrors.push(`单目标模式仅允许一个参与求解的目标，实际为 ${activeObjectives.length} 个`);
  activeObjectives.forEach(objective => {
    if (!['minimize', 'maximize'].includes(String(objective.objective_direction || ''))) formulaErrors.push(`${objective.name}: 必须明确选择最小化或最大化`);
    if (objectiveMode === 'weighted_sum' && (typeof objective.weight !== 'number' || !Number.isFinite(objective.weight))) formulaErrors.push(`${objective.name}: 加权和权重必须显式填写为有限数值`);
  });
  if (d.basic_info.builder_mode === 'generic_linear' && !d.advanced.generic_spec) formulaErrors.push('通用模型结构尚未编译');
  if (d.basic_info.builder_mode === 'generic_linear' && d.advanced.generic_spec && d.advanced.generic_spec.formula_compiler !== 'backend_authoritative_v2') formulaErrors.push('通用模型结构不是后端权威编译产物，请重新编译');
  if ((d.advanced.generic_spec?.constraints as Array<Record<string, unknown>> | undefined)?.some(row => row.compile_status === 'unsupported')) formulaErrors.push('通用模型结构中存在无法编译的约束公式');

  const enabledComponents = d.components.filter(component => component.enabled !== false);
  const componentMode = d.basic_info.builder_mode === 'component_based';
  const componentErrors = componentMode && !enabledComponents.length ? ['组件化建模至少选择一个启用的组件'] : dependencyErrors(d);
  const parameterErrors = parameterBindingErrors(d);
  const runtimeErrors = runtimeParameterErrors(d);
  const timeDimensionErrors = validateDraftTimeDimension(d);
  // A default solver or a cached type alone is not evidence of a model definition.
  const hasVariables = d.semantic.variables.length > 0 || enabledComponents.some(component => {
    const definition = component.definition as Record<string, unknown> | undefined;
    return Array.isArray(component.variables) && component.variables.length > 0 || Array.isArray(definition?.variables) && definition.variables.length > 0;
  });
  const hasSolveDefinition = Boolean(nativeBuilderType(d)) || d.formulas.some(formula => (formula.solve_participation || 'solve_active') === 'solve_active' && formula.dsl_formula.trim()) || enabledComponents.length > 0;
  const definitionReady = hasVariables && hasSolveDefinition && !semanticStructureErrors.length && !formulaErrors.length && !componentErrors.length;
  const problemType = definitionReady ? inferModelProblemType(d) : undefined;
  const problemErrors = definitionReady ? problemTypeErrors(d) : [];
  if (problemType === 'MINLP_RESERVED') problemErrors.push('当前模型被识别为 MINLP，平台当前未开放生产级 MINLP 求解。请改用 McCormick、一维或二维 PWL 等线性化策略。');
  const solverErrors = problemType ? solverCompatibilityErrors(d, problemType) : [];
  const bindingsApplicable = enabledComponents.some(component => getComponentBindingRows(component).length > 0);
  const runtimeParameters = d.semantic.parameters.filter(parameter => !systemTimeFieldCodes(d.time_dimension).has(parameter.code) && (parameter.sourceType || parameter.source_type || 'runtime') === 'runtime');
  const semanticReady = hasVariables && !semanticStructureErrors.length;

  const sections = {
    basic_info: checkedSection(basicInfoErrors),
    semantic_structure: checkedSection(semanticStructureErrors, semanticReady ? 'passed' : 'pending', semanticReady ? undefined : '请先定义模型变量及其语义。'),
    time_dimension: checkedSection(timeDimensionErrors, d.time_dimension.enabled ? 'passed' : 'not_applicable', d.time_dimension.enabled ? undefined : '当前为非时序模型。'),
    component_dependencies: checkedSection(componentErrors, componentMode ? 'passed' : 'not_applicable', componentMode ? undefined : '当前建模模式无需组件依赖检查。'),
    parameter_bindings: checkedSection(parameterErrors, bindingsApplicable ? 'passed' : componentMode && !enabledComponents.length ? 'pending' : 'not_applicable', bindingsApplicable ? undefined : '当前没有需要绑定的组件参数。'),
    formula: checkedSection(formulaErrors, hasSolveDefinition ? 'passed' : 'pending', !hasSolveDefinition || formulaErrors.length ? '请先完成数学展开和公式编译。' : undefined),
    runtime_parameters: checkedSection(runtimeErrors, semanticReady ? runtimeParameters.length ? 'passed' : 'not_applicable' : 'pending', !semanticReady ? '待模型语义定义后检查运行参数。' : runtimeParameters.length ? undefined : '当前没有运行时输入参数。'),
    problem_type: checkedSection(problemErrors, problemType ? 'passed' : 'pending', problemType ? undefined : '待模型语义、数学展开和公式检查完成后判断。'),
    solver_compatibility: checkedSection(solverErrors, problemType ? 'passed' : 'pending', problemType ? '已检查所配置求解器对当前问题类型的支持情况；运行环境需另行检测。' : '待问题类型确认后检查求解器兼容性。'),
  };
  return { valid: Object.values(sections).every(x => x.valid), problemType, sections };
}
