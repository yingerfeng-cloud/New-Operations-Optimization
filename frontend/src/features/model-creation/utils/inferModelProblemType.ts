import type { ModelDraft } from '../stores/modelCreationStore';
import { activeDraftForBuilderMode } from './builderModeTransition';
import { expressionDegree, parseExpressionStructure, type ExpressionNode } from './expressionStructure';

export type ModelProblemType = 'LP' | 'MILP' | 'QP' | 'MIQP' | 'NLP' | 'MINLP_RESERVED';
const integerTypes = new Set(['binary', 'bool', 'boolean', 'integer', 'integers', 'int', 'nonnegativeintegers', 'positiveintegers', 'nonpositiveintegers', 'negativeintegers']);
const linearizationComponents = new Set(['function_mapping_component', 'piecewise_linear_curve', 'function_mapping_2d_component', 'mccormick_bilinear_relaxation_component']);

export function isIntegerModelVariable(variable: Record<string, unknown>) {
  return integerTypes.has(String(variable.variableType || variable.variable_type || variable.domain || variable.type || '').replaceAll('_', '').trim().toLowerCase());
}

function solveActive(row: Record<string, unknown>) {
  const participation = String(row.solve_participation || row.participation || 'solve_active');
  return row.enabled !== false && row.participates_in_solve !== false && ['solve_active', 'solve', 'active', 'generated', 'template_builder'].includes(participation);
}

function rows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : [];
}

function expression(row: Record<string, unknown>) {
  return String(row.dsl_formula || row.formula || row.expression || row.math_constraint || '').trim();
}

function declaredType(row: Record<string, unknown>): ModelProblemType | undefined {
  const metadata = row.metadata as Record<string, unknown> | undefined;
  const value = String(row.problem_type_effect || row.problemType || row.problem_type || row.model_problem_type || metadata?.problemType || metadata?.problem_type || '').toUpperCase();
  if (value === 'MIP') return 'MILP';
  if (value === 'MINLP') return 'MINLP_RESERVED';
  return ['LP', 'MILP', 'QP', 'MIQP', 'NLP', 'MINLP_RESERVED'].includes(value) ? value as ModelProblemType : undefined;
}

function hasPiecewise(node: ExpressionNode): boolean {
  return node.kind === 'call' && ['piecewise', 'piecewise_2d'].includes(node.name || '') || node.children.some(hasPiecewise);
}

export function nativeBuilderType(draft: ModelDraft): ModelProblemType | undefined {
  if (!['template_based', 'domain_builder'].includes(draft.basic_info.builder_mode)) return;
  const builder = draft.problem_type_diagnosis?.native_builder;
  if (builder && builder.template_code === (draft.basic_info.template_code || draft.basic_info.model_code)) {
    return declaredType({ problem_type: builder.problem_type });
  }
}

/** Infer from the current solve structure. Solver choice and cached diagnoses
 * describe execution/previous revisions and are never mathematical evidence. */
export function inferModelProblemType(source: ModelDraft): ModelProblemType {
  const draft = activeDraftForBuilderMode(source);
  const components = draft.components.map(component => ({ ...((component.config || {}) as Record<string, unknown>), ...component })).filter(solveActive);
  const variables: Record<string, unknown>[] = [...draft.semantic.variables];
  const constraints: Record<string, unknown>[] = [];
  const objectives: Record<string, unknown>[] = [];
  const nativeType = nativeBuilderType(draft);
  const opaqueTypes: ModelProblemType[] = nativeType ? [nativeType] : [];
  let hasInteger = false;
  for (const component of components) {
    const definition = (component.definition || {}) as Record<string, unknown>;
    const type = String(component.type || component.component_id || '');
    const strategy = String(component.solve_strategy || definition.linearization_strategy || '');
    if (linearizationComponents.has(type)) {
      if (strategy === 'display_only') continue;
      hasInteger ||= type === 'function_mapping_component' || type === 'piecewise_linear_curve' || type === 'function_mapping_2d_component' && (!strategy || strategy === 'triangulated_milp_exact');
      continue;
    }
    const componentVariables = rows(component.variables).length ? rows(component.variables) : rows(definition.variables);
    variables.push(...componentVariables);
    const componentConstraints = rows(component.generated_constraints || component.constraints || definition.generated_constraints || definition.constraints);
    const componentObjectives = rows(component.generated_objective_terms || component.objective_terms || definition.generated_objective_terms || definition.objective_terms);
    constraints.push(...componentConstraints);
    objectives.push(...componentObjectives);
    // Use capability summaries only for opaque catalog components. Actual
    // variables and formulas take precedence over a previous type label.
    if (!componentVariables.length && ![...componentConstraints, ...componentObjectives].some(expression)) {
      const hint = declaredType({ ...definition, ...component });
      if (hint) opaqueTypes.push(hint);
      if (Array.isArray(definition.variable_types)) hasInteger ||= definition.variable_types.some(value => integerTypes.has(String(value).toLowerCase()));
    }
  }
  const activeFormulas = draft.formulas.filter(formula => solveActive(formula as unknown as Record<string, unknown>));
  for (const formula of activeFormulas) {
    (formula.kind === 'objective' ? objectives : constraints).push(formula as unknown as Record<string, unknown>);
  }
  const legacy = draft as unknown as Record<string, unknown>;
  if (!nativeType && !activeFormulas.some(formula => formula.kind === 'constraint')) constraints.push(...rows(legacy.constraints), ...rows(legacy.generated_constraints));
  if (!nativeType && !activeFormulas.some(formula => formula.kind === 'objective')) objectives.push(...rows(draft.objective?.terms));
  const names = new Set(variables.map(variable => String(variable.code || variable.name || variable.key || '')).filter(Boolean));
  hasInteger ||= variables.some(isIntegerModelVariable) || opaqueTypes.some(type => ['MILP', 'MIQP', 'MINLP_RESERVED'].includes(type));
  const degreeOf = (row: Record<string, unknown>) => {
    if (!solveActive(row)) return 0;
    if (['piecewise', 'piecewise_2d', 'mccormick'].includes(String(row.type || ''))) {
      hasInteger ||= String(row.type).startsWith('piecewise');
      return 1;
    }
    const text = expression(row);
    if (!text) return ({ quadratic: 2, nonlinear: Infinity } as Record<string, number>)[String(row.expression_class)] || 0;
    const root = parseExpressionStructure(text);
    if (!root) return Infinity;
    hasInteger ||= hasPiecewise(root);
    return expressionDegree(root, names);
  };
  const constraintDegrees = constraints.map(degreeOf);
  const objectiveDegree = Math.max(0, ...objectives.map(degreeOf));
  const nonlinear = constraintDegrees.some(degree => degree > 1) || objectiveDegree > 2 || opaqueTypes.some(type => type === 'NLP' || type === 'MINLP_RESERVED');
  if (nonlinear) return hasInteger ? 'MINLP_RESERVED' : 'NLP';
  if (objectiveDegree === 2 || opaqueTypes.some(type => type === 'QP' || type === 'MIQP')) return hasInteger ? 'MIQP' : 'QP';
  return hasInteger ? 'MILP' : 'LP';
}
