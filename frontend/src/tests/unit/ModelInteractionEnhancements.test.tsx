import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { StepSectionNav } from '../../features/model-creation/components/StepSectionNav';
import { ModelInspectionDrawer } from '../../features/model-creation/components/ModelInspectionDrawer';
import { createInitialDraft } from '../../features/model-creation/stores/modelCreationStore';
import { validateModelDraft } from '../../features/model-creation/utils/validateModelDraft';

test('step section navigation renders anchors and selects a section', () => {
  const scrollContainer = document.createElement('main');
  const windowScrollSpy = vi.spyOn(window, 'addEventListener');
  const containerScrollSpy = vi.spyOn(scrollContainer, 'addEventListener');
  render(<><StepSectionNav containerId="content" scrollContainer={scrollContainer} resetKey={1} items={[{ key: 'a', label: '基础信息' }, { key: 'b', label: '目标策略' }]} /><div id="content"><h3 data-section-key="a">基础信息</h3><h3 data-section-key="b">目标策略</h3></div></>);
  expect(containerScrollSpy).toHaveBeenCalledWith('scroll', expect.any(Function), { passive: true });
  expect(windowScrollSpy.mock.calls.filter(([event]) => event === 'scroll')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: '目标策略' }));
  expect(screen.getByRole('button', { name: '目标策略' })).toHaveClass('active');
  fireEvent.scroll(scrollContainer);
  expect(screen.getByRole('button', { name: '目标策略' })).toHaveClass('active');
});

test('model inspection opens with summary, blockers and navigation', () => {
  const draft = createInitialDraft(); const onNavigate = vi.fn();
  render(<ModelInspectionDrawer open draft={draft} workspace={{ mode: 'new', sessionId: 's', initialized: true, dirty: true }} validation={validateModelDraft(draft)} steps={[{ title: '基础信息', description: '', sectionKeys: ['basic_info'] }, { title: '模型语义', description: '', sectionKeys: ['semantic_structure', 'component_dependencies', 'parameter_bindings'] }, { title: '数学展开', description: '', sectionKeys: ['formula', 'problem_type'] }, { title: '运行参数', description: '', sectionKeys: ['runtime_parameters'] }, { title: '校验发布', description: '', sectionKeys: ['solver_compatibility'] }]} tested={false} onClose={vi.fn()} onNavigate={onNavigate} />);
  expect(screen.getByText('模型摘要')).toBeInTheDocument();
  expect(screen.getByText('发布条件')).toBeInTheDocument();
  fireEvent.click(screen.getAllByText('前往处理')[0]);
  expect(onNavigate).toHaveBeenCalled();
});

test.each(['generic_linear', 'component_based'] as const)('a new %s model shows pending checks and Chinese labels', builderMode => {
  const draft = createInitialDraft();
  draft.basic_info.builder_mode = builderMode;
  render(<ModelInspectionDrawer open draft={draft} workspace={{ mode: 'new', sessionId: 'new', initialized: true, dirty: false }} validation={validateModelDraft(draft)} steps={[]} tested={false} onClose={vi.fn()} onNavigate={vi.fn()} />);
  const dialog = screen.getByRole('dialog', { name: '模型检查' });
  expect(within(dialog).getByText('待数学展开确认')).toBeInTheDocument();
  expect(within(dialog).getByText('待问题类型确认')).toBeInTheDocument();
  expect(within(dialog).getByText('非时序模型')).toBeInTheDocument();
  expect(dialog.querySelector('[data-check-section="problem_type"]')).toHaveTextContent('问题类型待检查');
  expect(dialog.querySelector('[data-check-section="solver_compatibility"]')).toHaveTextContent('求解器兼容性待检查');
  expect(within(dialog).getByText('○ 草稿待保存')).toBeInTheDocument();
  expect(within(dialog).getByText('○ 求解器待问题类型确认')).toBeInTheDocument();
  for (const rawLabel of ['LP', 'HiGHS', 'basic_info', 'semantic_structure', 'not_applicable', 'solver_compatibility']) {
    expect(within(dialog).queryByText(rawLabel, { exact: true })).not.toBeInTheDocument();
  }
});

test('saved and tested models require observed solver availability before meeting publish conditions', () => {
  const draft = createInitialDraft();
  draft.basic_info.name = '检查模型';
  draft.basic_info.scenario = '资源分配';
  draft.semantic.variables = [{ code: 'x', name: '产量' }];
  draft.formulas = [{ formula_id: 'obj', name: '成本', kind: 'objective', objective_direction: 'minimize', dsl_formula: 'x', display_formula: 'x', tokens: [], foreach: [], referenced_sets: [], referenced_parameters: [], referenced_variables: [], free_indices: [], compile_status: 'ready' }];
  draft.advanced.generic_spec = { formula_compiler: 'backend_authoritative_v2' };
  const props = { open: true, draft, workspace: { mode: 'edit' as const, sessionId: 'saved', currentAssetId: 'MODEL-1', initialized: true, dirty: false }, validation: validateModelDraft(draft), steps: [], tested: true, onClose: vi.fn(), onNavigate: vi.fn() };
  const { rerender } = render(<ModelInspectionDrawer {...props} />);
  expect(screen.getByText('○ 求解器状态待检测')).toBeInTheDocument();
  expect(screen.getByText('暂不满足发布条件')).toBeInTheDocument();
  rerender(<ModelInspectionDrawer {...props} solverAvailable={false} />);
  expect(screen.getByText('○ 求解器不可用')).toBeInTheDocument();
  expect(screen.getByText('暂不满足发布条件')).toBeInTheDocument();
  rerender(<ModelInspectionDrawer {...props} solverAvailable />);
  expect(screen.getByText('✓ 求解器可用')).toBeInTheDocument();
  expect(screen.getByText('满足发布条件')).toBeInTheDocument();
  expect(screen.getByText('LP')).toBeInTheDocument();
  expect(screen.getByText('HiGHS')).toBeInTheDocument();
  rerender(<ModelInspectionDrawer {...props} solverAvailable solverStatusFailed />);
  expect(screen.getByText('○ 求解器状态检测失败')).toBeInTheDocument();
  expect(screen.getByText('暂不满足发布条件')).toBeInTheDocument();
});
