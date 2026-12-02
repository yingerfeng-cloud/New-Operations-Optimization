import cases from '../../../../tests/fixtures/problem_type_cases.json';
import { createBlankDraft, type ModelDraft } from '../../features/model-creation/stores/modelCreationStore';
import { inferModelProblemType } from '../../features/model-creation/utils/inferModelProblemType';

interface Case {
  id: string; expected: string; mode?: string; variables: Record<string, unknown>[];
  formulas: Record<string, unknown>[]; extra_formulas?: Record<string, unknown>[];
  components?: Record<string, unknown>[]; advanced?: Record<string, unknown>; runtime_parameters?: Record<string, unknown>;
}

test.each(cases as Case[])('$id is $expected for every solver', fixture => {
  const draft = createBlankDraft();
  draft.basic_info.builder_mode = (fixture.mode || 'component_based') as ModelDraft['basic_info']['builder_mode'];
  draft.semantic.variables = fixture.variables as ModelDraft['semantic']['variables'];
  draft.formulas = [...fixture.formulas, ...(fixture.extra_formulas || [])].map((formula, index) => ({
    formula_id: `f${index}`, name: `公式${index}`, display_formula: String(formula.dsl_formula),
    tokens: [], foreach: [], referenced_sets: [], referenced_parameters: [], referenced_variables: [], free_indices: [], compile_status: 'ready', ...formula,
    kind: formula.kind as 'constraint' | 'objective', dsl_formula: String(formula.dsl_formula),
  })) as ModelDraft['formulas'];
  draft.components = fixture.components || [];
  draft.advanced = fixture.advanced || {};
  draft.runtime_parameters = fixture.runtime_parameters || {};
  for (const solver of ['HiGHS', 'Ipopt', 'unknown']) {
    draft.basic_info.solver = solver;
    expect(inferModelProblemType(draft), `${fixture.id} / ${solver}`).toBe(fixture.expected);
  }
});
