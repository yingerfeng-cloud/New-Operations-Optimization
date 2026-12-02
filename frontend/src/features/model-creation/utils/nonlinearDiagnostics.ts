import type { ModelDraft } from '../stores/modelCreationStore';
import { expressionDegree, expressionVariables, parseExpressionStructure, type ExpressionNode } from './expressionStructure';

export interface NonlinearDiagnostic {
  expression: string;
  nonlinear_type: 'bilinear' | 'division' | 'quadratic' | 'high_order_power' | 'function_1d' | 'function_2d' | 'general_nonlinear_function';
  involved_variables: string[];
  recommended_strategy: string[];
  supported_by_current_solver: boolean;
  quadratic_objective?: boolean;
  risk_level: 'low' | 'medium' | 'high';
  message: string;
  converted?: boolean;
  blocking?: boolean;
  source?: string;
}

export interface NonlinearReport {
  count: number;
  relationships: NonlinearDiagnostic[];
  blocking_items: NonlinearDiagnostic[];
  warning_items: NonlinearDiagnostic[];
  has_blocking_nonlinearity: boolean;
}

const GENERAL_FUNCTIONS = new Set(['exp', 'log', 'sin', 'cos', 'sqrt', 'tan']);

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function variableRefPattern(variableCodes: string[]) {
  const codes = variableCodes.map(escapeRegExp).join('|');
  return codes ? new RegExp(`\\b(${codes})(?![A-Za-z0-9_])(?:\\[[^\\]]+\\])?`, 'g') : undefined;
}

function variableRefs(text: string, variableCodes: string[]) {
  const pattern = variableRefPattern(variableCodes);
  if (!pattern) return [];
  return [...text.matchAll(pattern)].map(match => match[0]);
}

function dedupe(rows: NonlinearDiagnostic[]) {
  const seen = new Set<string>();
  return rows.filter(row => {
    const key = `${row.source}|${row.expression}|${row.nonlinear_type}|${row.involved_variables.join(',')}|${row.converted ? '1' : '0'}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function analyzeFormulaText(expression: string, variableCodes: string[], source?: string): NonlinearDiagnostic[] {
  const text = expression.trim();
  if (!text) return [];
  const variables = new Set(variableCodes);
  const root = parseExpressionStructure(text);
  const rows: NonlinearDiagnostic[] = [];
  const add = (type: NonlinearDiagnostic['nonlinear_type'], involved: string[], converted = false) => {
    const objectiveTerm = !/[<>=]/.test(text) && root && expressionDegree(root, variables) === 2 && ['bilinear', 'quadratic'].includes(type);
    const quadratic = type === 'quadratic';
    const messages: Record<NonlinearDiagnostic['nonlinear_type'], string> = {
      bilinear: `检测到双线性项 ${involved[0]} * ${involved[1]}。当前 HiGHS 不能直接求解。可选策略：McCormick 松弛 / 二维 PWL / NLP 预留。`,
      division: '检测到变量出现在分母中，当前 HiGHS 不能直接求解。',
      quadratic: '检测到平方项，二次目标需在绑定参数后校验曲率。',
      high_order_power: '检测到高次幂、分数幂或负幂，建议 PWL 或 NLP 求解。',
      function_1d: converted ? '函数资产已通过一维 PWL 转换。' : '检测到未转换的一维函数，请配置函数资产和求解策略。',
      function_2d: converted ? '函数资产已通过二维 PWL 转换。' : '检测到未转换的二维函数，请配置函数资产和求解策略。',
      general_nonlinear_function: '检测到一般非线性函数。',
    };
    rows.push({ expression: text, nonlinear_type: type, involved_variables: involved, recommended_strategy: type === 'bilinear' ? ['mccormick_relaxation', 'piecewise_2d', 'nlp_reserved'] : quadratic ? ['qp', 'piecewise_1d'] : ['piecewise_1d', 'nlp_reserved'], supported_by_current_solver: converted, risk_level: converted ? 'low' : quadratic ? 'medium' : 'high', quadratic_objective: Boolean(objectiveTerm), message: objectiveTerm ? '二次目标将在参数绑定后校验曲率。' : messages[type], converted, blocking: !converted && !quadratic && !objectiveTerm, source });
  };
  if (!root) {
    if (variableRefs(text, variableCodes).length) add('general_nonlinear_function', variableRefs(text, variableCodes));
    return rows;
  }
  const visit = (node: ExpressionNode) => {
    const refs = expressionVariables(node, variables);
    if (node.kind === 'binary') {
      const [left, right] = node.children;
      if (node.operator === '*' && expressionDegree(left, variables) > 0 && expressionDegree(right, variables) > 0) {
        add('bilinear', [...expressionVariables(left, variables), ...expressionVariables(right, variables)]);
      } else if (node.operator === '/' && expressionDegree(right, variables) > 0) add('division', refs);
      else if ((node.operator === '^' || node.operator === '**') && expressionDegree(node, variables) > 1 && refs.length) {
        add(expressionDegree(node, variables) === 2 ? 'quadratic' : 'high_order_power', refs);
      }
    } else if (node.kind === 'call' && refs.length && expressionDegree(node, variables) > 0 && !['sum', 'delta'].includes(node.name || '')) {
      const converted = ['piecewise', 'piecewise_2d'].includes(node.name || '') && expressionDegree(node, variables) <= 1;
      const type = GENERAL_FUNCTIONS.has(node.name || '') || ['abs', 'min', 'max'].includes(node.name || '') ? 'general_nonlinear_function' : node.children.length > 1 ? 'function_2d' : 'function_1d';
      add(type, refs, converted);
    }
    node.children.forEach(visit);
  };
  visit(root);
  return dedupe(rows);
}

function finite(value: unknown) {
  return value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value));
}

function componentType(component: Record<string, unknown>) {
  return String(component.type || component.component_id || '');
}

export function analyzeDraftNonlinear(draft: ModelDraft): NonlinearReport {
  draft = { ...draft, components: draft.components.filter(component => component.enabled !== false) };
  const variableCodes = draft.semantic.variables.map(variable => variable.code).filter(Boolean);
  const rows: NonlinearDiagnostic[] = [];
  for (const [index, formula] of draft.formulas.entries()) {
    if (formula.solve_participation === 'preview_only' || formula.solve_participation === 'disabled') continue;
    rows.push(...analyzeFormulaText(formula.dsl_formula, variableCodes, `formulas[${index}]`));
  }
  for (const [index, component] of draft.components.entries()) {
    const type = componentType(component);
    if (type === 'function_mapping_component' || type === 'piecewise_linear_curve') {
      rows.push({ expression: `${String(component.y || 'y')} == f(${String(component.x || 'x')})`, nonlinear_type: 'function_1d', involved_variables: [String(component.x || '')].filter(Boolean), recommended_strategy: ['piecewise_1d'], supported_by_current_solver: true, risk_level: 'low', message: '一维函数资产已转换为一维 PWL。', converted: true, blocking: false, source: `components[${index}]` });
    }
    if (type === 'function_mapping_2d_component') {
      rows.push({ expression: `${String(component.z || 'z')} == f(${String(component.x || 'x')}, ${String(component.y || 'y')})`, nonlinear_type: 'function_2d', involved_variables: [String(component.x || ''), String(component.y || '')].filter(Boolean), recommended_strategy: ['piecewise_2d'], supported_by_current_solver: true, risk_level: 'medium', message: '二维函数资产已转换为二维 PWL；注意 MILP 规模风险。', converted: true, blocking: false, source: `components[${index}]` });
    }
    if (type === 'mccormick_bilinear_relaxation_component') {
      const boundsOk = ['x_lower', 'x_upper', 'y_lower', 'y_upper'].every(key => finite(component[key]));
      rows.push({ expression: `${String(component.w || 'w')} ~= ${String(component.x || 'x')} * ${String(component.y || 'y')}`, nonlinear_type: 'bilinear', involved_variables: [String(component.x || ''), String(component.y || '')].filter(Boolean), recommended_strategy: ['mccormick_relaxation'], supported_by_current_solver: boundsOk, risk_level: boundsOk ? 'medium' : 'high', message: boundsOk ? '双线性项已配置 McCormick 松弛；结果存在松弛误差风险。' : 'McCormick 缺少 x/y 有限上下界，必须补齐后才能发布。', converted: boundsOk, blocking: !boundsOk, source: `components[${index}]` });
    }
  }
  const relationships = dedupe(rows);
  const blocking_items = relationships.filter(item => item.blocking);
  return { count: relationships.length, relationships, blocking_items, warning_items: relationships.filter(item => !item.blocking && ['medium', 'high'].includes(item.risk_level)), has_blocking_nonlinearity: blocking_items.length > 0 };
}

export function firstBilinearDiagnostic(draft: ModelDraft) {
  return analyzeDraftNonlinear(draft).relationships.find(item => item.nonlinear_type === 'bilinear' && !item.converted);
}
