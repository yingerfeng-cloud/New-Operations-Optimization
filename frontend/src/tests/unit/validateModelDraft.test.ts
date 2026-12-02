import { validateModelDraft } from '../../features/model-creation/utils/validateModelDraft';
import { createInitialDraft, type ModelDraft } from '../../features/model-creation/stores/modelCreationStore';

function baseDraft(): ModelDraft {
  const draft = createInitialDraft();
  draft.semantic.sets = [{ code: 'time', name: '时段', values: [0] }];
  draft.semantic.variables = [{ code: 'p', name: '出力', dimension: ['time'], domain: 'NonNegativeReals' }];
  draft.semantic.parameters = [{ code: 'load', name: '负荷', dimension: ['time'], sourceType: 'runtime', source_type: 'runtime', required: true }];
  draft.formulas = [{
    formula_id: 'obj',
    name: '目标',
    kind: 'objective',
    display_formula: 'p[t]',
    dsl_formula: 'p[t]',
    tokens: [],
    foreach: [],
    referenced_sets: [],
    referenced_parameters: [],
    referenced_variables: [],
    free_indices: [],
    compile_status: 'ready',
  }];
  return draft;
}

test('blocks generic linear publish before generic_spec compile', () => {
  const result = validateModelDraft(baseDraft());
  expect(result.valid).toBe(false);
  expect(result.sections.formula.errors).toContain('通用模型结构尚未编译');
});

test('blocks missing required runtime parameters', () => {
  const draft = baseDraft();
  draft.advanced.generic_spec = { variables: [{ name: 'p', indices: ['time'] }], objective: { terms: [{ var: 'p', key: ['time'] }] } };
  const result = validateModelDraft(draft);
  expect(result.sections.runtime_parameters.errors).toContain('运行参数 负荷 load 缺少必填值');
});

test('requires semantic and formula names for explainability', () => {
  const draft = baseDraft();
  draft.semantic.parameters[0].name = '';
  draft.formulas[0].name = '';

  const result = validateModelDraft(draft);

  expect(result.sections.semantic_structure.errors).toContain('参数 load名称必填（用于模型解释）');
  expect(result.sections.formula.errors).toContain('公式 obj名称必填（用于模型解释）');
});

test('requires unique names for user-authored formulas', () => {
  const draft = baseDraft();
  draft.formulas.push({ ...draft.formulas[0], formula_id: 'obj-copy' });

  expect(validateModelDraft(draft).sections.formula.errors).toContain('公式名称必须唯一：目标');
});

test('allows generated preview formulas to share a display name when their ids differ', () => {
  const draft = baseDraft();
  draft.basic_info.builder_mode = 'component_based';
  draft.components = [{ component_id: 'hydro_volume_bounds' }];
  draft.formulas = [
    { ...draft.formulas[0], formula_id: 'hydro_volume_min', name: '库容上下限组件', kind: 'constraint', solve_participation: 'preview_only' },
    { ...draft.formulas[0], formula_id: 'hydro_volume_max', name: '库容上下限组件', kind: 'constraint', solve_participation: 'preview_only' },
  ];

  expect(validateModelDraft(draft).sections.formula.errors).not.toContain('公式名称必须唯一：库容上下限组件');
});

test('native template previews can contain prose while executable constraints still need formulas', () => {
  const draft = baseDraft();
  draft.basic_info.builder_mode = 'template_based';
  draft.basic_info.template_code = 'chp_dispatch';
  draft.problem_type_diagnosis = { native_builder: { template_code: 'chp_dispatch', problem_type: 'LP' } };
  draft.formulas = [{
    ...draft.formulas[0], kind: 'constraint', dsl_formula: 'heat power feasible region', solve_participation: 'preview_only',
  }];

  const preview = validateModelDraft(draft);
  expect(preview.sections.formula.status).toBe('passed');
  expect(preview.problemType).toBe('LP');

  draft.formulas[0].solve_participation = 'solve_active';
  const active = validateModelDraft(draft);
  expect(active.sections.formula.status).toBe('failed');
  expect(active.sections.formula.errors.join(' ')).toContain('约束表达式必须包含');
});

test('blocks missing component dependencies', () => {
  const draft = baseDraft();
  draft.basic_info.builder_mode = 'component_based';
  draft.semantic.variables = [];
  draft.formulas = [];
  draft.components = [{ component_id: 'storage_soc', dependencies: ['storage_power_limit'] }];
  const result = validateModelDraft(draft);
  expect(result.sections.component_dependencies.errors).toContain('storage_soc 缺少依赖 storage_power_limit');
});

test('blocks self and cyclic component dependencies without duplicate messages', () => {
  const draft = baseDraft();
  draft.basic_info.builder_mode = 'component_based';
  draft.components = [
    { component_id: 'self_component', depends_on: ['self_component'] },
    { component_id: 'cycle_a', depends_on: ['cycle_b'], dependencies: ['cycle_b'] },
    { component_id: 'cycle_b', depends_on: ['cycle_a'] },
  ];

  const errors = validateModelDraft(draft).sections.component_dependencies.errors;
  expect(errors).toContain('self_component 不能依赖自身');
  expect(errors).toContain('组件依赖存在循环：cycle_a → cycle_b → cycle_a');
  expect(errors.filter(error => error.includes('cycle_a 缺少依赖'))).toHaveLength(0);
});

test('disabled components do not introduce dependency blockers', () => {
  const draft = baseDraft();
  draft.basic_info.builder_mode = 'component_based';
  draft.components = [{
    component_id: 'disabled_component',
    enabled: false,
    depends_on: ['not_selected'],
    parameters: [{ code: 'disabled_parameter', required: true }],
  }];

  expect(validateModelDraft(draft).sections.component_dependencies.errors).toEqual(['组件化建模至少选择一个启用的组件']);
  expect(validateModelDraft(draft).sections.parameter_bindings.errors).toEqual([]);
});

test('requires model-stage bindings for required component parameter interfaces', () => {
  const draft = baseDraft();
  draft.basic_info.builder_mode = 'component_based';
  draft.components = [{
    component_id: 'efficiency_component',
    parameters: [{ code: 'efficiency', name: '效率', required: true }],
  }];

  expect(validateModelDraft(draft).sections.parameter_bindings.errors).toContain(
    '组件 efficiency_component 参数绑定 efficiency 缺失',
  );

  draft.components[0].parameter_bindings = [{
    component_parameter: 'efficiency',
    model_parameter: 'load',
    required: true,
    status: 'bound',
  }];
  expect(validateModelDraft(draft).sections.parameter_bindings.errors).toEqual([]);
});

function completeScalarDraft(): ModelDraft {
  const draft = createInitialDraft();
  draft.basic_info.name = '标量模型';
  draft.basic_info.scenario = '资源分配';
  draft.semantic.variables = [{ code: 'p', name: '产量', variableType: 'continuous' }];
  draft.formulas = [{ ...baseDraft().formulas[0], dsl_formula: 'p', display_formula: 'p', objective_direction: 'minimize' }];
  draft.advanced.generic_spec = { formula_compiler: 'backend_authoritative_v2', variables: [{ name: 'p' }], objective: { terms: [{ var: 'p' }] }, constraints: [] };
  return draft;
}

test('a blank draft has no diagnosed type and leaves dependent checks pending', () => {
  const result = validateModelDraft(createInitialDraft());
  expect(result.problemType).toBeUndefined();
  expect(result.sections.problem_type).toMatchObject({ valid: false, status: 'pending', errors: [] });
  expect(result.sections.solver_compatibility).toMatchObject({ valid: false, status: 'pending', errors: [] });
  expect(result.sections.runtime_parameters.status).toBe('pending');
  expect(result.sections.time_dimension.status).toBe('not_applicable');
  expect(result.sections.component_dependencies.status).toBe('not_applicable');
  expect(result.sections.parameter_bindings.status).toBe('not_applicable');
  expect(result.valid).toBe(false);
});

test('cached metadata and a default solver cannot diagnose a blank model', () => {
  const draft = createInitialDraft();
  draft.basic_info.solver = 'Ipopt';
  draft.advanced.generic_spec = { formula_compiler: 'backend_authoritative_v2', problem_type_diagnosis: { inferred_problem_type: 'NLP' } };
  expect(validateModelDraft(draft).problemType).toBeUndefined();
  expect(validateModelDraft(draft).sections.solver_compatibility.status).toBe('pending');
});

test('a compiled model without explicit constraints can be diagnosed and validated', () => {
  const result = validateModelDraft(completeScalarDraft());
  expect(result.valid).toBe(true);
  expect(result.problemType).toBe('LP');
  expect(result.sections.problem_type.status).toBe('passed');
  expect(result.sections.solver_compatibility.status).toBe('passed');
  expect(result.sections.runtime_parameters.status).toBe('not_applicable');
});

test('changing the solver does not change the mathematical problem type', () => {
  const draft = completeScalarDraft();
  draft.basic_info.solver = 'Ipopt';
  const result = validateModelDraft(draft);
  expect(result.problemType).toBe('LP');
  expect(result.sections.problem_type.status).toBe('passed');
  expect(result.sections.solver_compatibility).toMatchObject({ status: 'failed', valid: false, errors: ['求解器 Ipopt 不支持当前问题类型 LP'] });
});

test.each([
  ['continuous', 'p', 'HiGHS', 'LP', true],
  ['integer', 'p', 'HiGHS', 'MILP', true],
  ['binary', 'p', 'Ipopt', 'MILP', false],
  ['continuous', 'sin(p)', 'Ipopt', 'NLP', true],
  ['continuous', 'sin(p)', 'HiGHS', 'NLP', false],
  ['continuous', 'p^2', 'HiGHS', 'QP', false],
  ['integer', 'p^2', 'HiGHS', 'MIQP', false],
  ['integer', 'sin(p)', 'Ipopt', 'MINLP_RESERVED', false],
] as const)('checks %s / %s / %s against actual type %s', (variableType, expression, solver, problemType, compatible) => {
  const draft = completeScalarDraft();
  draft.semantic.variables[0].variableType = variableType;
  draft.formulas[0].dsl_formula = expression;
  draft.basic_info.solver = solver;
  const result = validateModelDraft(draft);
  expect(result.problemType).toBe(problemType);
  expect(result.sections.solver_compatibility.valid).toBe(compatible);
  if (!compatible) expect(result.valid).toBe(false);
});

test('incomplete or stale compilation returns diagnosis and compatibility to pending', () => {
  const draft = completeScalarDraft();
  delete draft.advanced.generic_spec;
  expect(validateModelDraft(draft).sections.problem_type.status).toBe('pending');
  draft.advanced.generic_spec = { formula_compiler: 'backend_authoritative_v2' };
  draft.formulas[0].compile_status = 'stale';
  const stale = validateModelDraft(draft);
  expect(stale.problemType).toBeUndefined();
  expect(stale.sections.formula.status).toBe('failed');
  expect(stale.sections.solver_compatibility.status).toBe('pending');
});

test('integer variables are not hidden by an older LP diagnosis', () => {
  const draft = completeScalarDraft();
  draft.semantic.variables[0].domain = 'NonNegativeIntegers';
  delete draft.semantic.variables[0].variableType;
  draft.advanced.generic_spec!.problem_type_diagnosis = { inferred_problem_type: 'LP' };
  expect(validateModelDraft(draft).problemType).toBe('MILP');
});

test('a previous nonlinear diagnosis does not survive a change to linear formulas', () => {
  const draft = completeScalarDraft();
  draft.advanced.generic_spec!.problem_type_diagnosis = { inferred_problem_type: 'MINLP_RESERVED' };
  expect(validateModelDraft(draft)).toMatchObject({ valid: true, problemType: 'LP' });
});

test('disabled components and formulas do not change the type or add blockers', () => {
  const draft = completeScalarDraft();
  draft.components = [{ component_id: 'function_mapping_2d_component', enabled: false, problem_type: 'MINLP_RESERVED', solve_strategy: 'triangulated_milp_exact' }];
  draft.formulas.push({ ...draft.formulas[0], formula_id: 'disabled', name: '停用约束', kind: 'constraint', solve_participation: 'disabled', dsl_formula: 'sin(p)', compile_status: 'draft' });
  expect(validateModelDraft(draft)).toMatchObject({ valid: true, problemType: 'LP' });
});
