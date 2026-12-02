import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, vi } from 'vitest';
import {
  ModelComponentPanel,
  ModelGenericPanel,
  ModelGovernancePanel,
  ModelHistoryPanel,
  ModelRuntimePanel,
  ModelSemanticPanel,
} from '../../features/model-center/ModelAssetPanels';
import { ModelCenterPage } from '../../pages/ModelCenter/ModelCenterPage';
import { cloneTemplate } from '../../api/templates';
import type { ModelAsset } from '../../types/model';
import { renderWithQueryClient } from '../testUtils';

const testState = vi.hoisted(() => {
  const modelSample: ModelAsset = {
    id: 'model_001',
    template_id: 'day_ahead_dispatch',
    name: '日前调度模型',
    scene: 'power_dispatch',
    version: 'v1.0',
    status: 'published',
    solver: 'HiGHS',
    problem_type: 'LP',
    model_problem_type: 'LP',
    build_mode: 'generic_linear',
    updated_at: '2026-06-23 12:00:00',
    published_at: '2026-06-23 12:10:00',
    tested_at: '2026-06-23 12:20:00',
    content_hash: 'content-v1',
    tested_content_hash: 'content-v1',
    semantic_spec: {
      sets: [{ code: 'time', name: '时段' }],
      parameters: [{ code: 'load', name: '负荷', dimension: ['time'], unit: 'MW' }],
      variables: [{ code: 'p_grid', name: '电网功率', dimension: ['time'], unit: 'MW' }],
    },
    generic_spec: {
      sets: { time: [1, 2] },
      variables: [{ name: 'p_grid', indices: ['time'], lb: 0 }],
      constraints: [{ name: '负荷平衡', formula: 'p_grid[t] == load[t]' }],
      objective: { sense: 'min', terms: [{ name: '购电成本', formula: 'price[t] * p_grid[t]', coef_param: 'price' }] },
    },
    component_spec: {
      components: [{ component_id: 'power_balance', version: '1.0.0', enabled: true }],
    },
    parameter_schema: {
      parameters: [{ code: 'load', name: '负荷', dimension: ['time'], required: true, default_value: [10, 12] }],
      parameter_bindings: [{ component_parameter: 'load', model_parameter: 'load', status: 'bound' }],
    },
    parameters: { load: [10, 12] },
    validation_warnings: [{ field: 'solver', message: '测试用例未覆盖极端负荷' }],
    dry_run_result: {
      structure_check: { status: 'passed', errors: [] },
      solver_check: { status: 'passed', warnings: [] },
    },
  };
  return {
    routeId: 'model_001' as string | undefined,
    modelSample,
    assetDetail: {
      basic_info: modelSample,
      semantic_spec: modelSample.semantic_spec,
      generic_spec: modelSample.generic_spec,
      component_spec: modelSample.component_spec,
      parameter_schema: modelSample.parameter_schema,
      parameters: modelSample.parameters,
      publish_info: {
        status: 'published',
        published_at: modelSample.published_at,
        tested_at: modelSample.tested_at,
        dry_run_status: 'passed',
        dry_run_result: modelSample.dry_run_result,
      },
      skill_info: { skill_name: 'run_day_ahead_dispatch', model_version: 'v1.0' },
      version_info: {
        version: 'v1.0',
        parameter_schema_version: '1.0.0',
        objective_version: '1.0.0',
        component_versions: [{ component_id: 'power_balance', version: '1.0.0' }],
      },
      recent_invocations: [{ created_at: '2026-06-23 12:30:00', caller: 'api', status: 'success', objective_value: 120 }],
      recent_tasks: [{ task_id: 'task_001', status: 'completed', duration_seconds: 2 }],
    },
    publishModel: vi.fn(async (id: string) => ({ ...modelSample, id, status: 'published' })),
    testModel: vi.fn(async (id: string) => ({ ...modelSample, id, status: 'trial' })),
    copyModel: vi.fn(async (id: string) => ({ ...modelSample, id: `${id}_copy`, name: '日前调度模型 副本' })),
    offlineModel: vi.fn(async (id: string) => ({ ...modelSample, id, status: 'offline' })),
    returnModelToDraft: vi.fn(async (id: string) => ({ ...modelSample, id, status: 'developing', tested_at: undefined, tested_content_hash: undefined })),
    getModel: vi.fn(async (id: string) => ({ ...modelSample, id, name: id === 'model_002' ? '模型 B' : modelSample.name })),
    getModelAssetDetail: vi.fn(async (id: string): Promise<any> => ({ ...modelSample, id })),
  };
});

vi.mock('../../api/models', () => ({
  getModels: async () => [testState.modelSample],
  getModel: testState.getModel,
  getModelAssetDetail: testState.getModelAssetDetail,
  publishModel: testState.publishModel,
  testModel: testState.testModel,
  copyModel: testState.copyModel,
  offlineModel: testState.offlineModel,
  returnModelToDraft: testState.returnModelToDraft,
}));

vi.mock('../../api/templates', () => ({
  getTemplates: async () => [{ code: 'day_ahead_dispatch', name: '日前调度模板', scenario: 'power_dispatch' }],
  cloneTemplate: vi.fn(async () => testState.modelSample),
}));

const navigate = vi.fn();
vi.mock('react-router-dom', async importOriginal => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate, useParams: () => ({ id: testState.routeId }) };
});

function renderPage() {
  return renderWithQueryClient(
    <MemoryRouter>
      <ModelCenterPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  navigate.mockReset();
  vi.mocked(cloneTemplate).mockClear();
  testState.routeId = 'model_001';
  testState.modelSample.status = 'published';
  testState.modelSample.published_at = '2026-06-23 12:10:00';
  testState.modelSample.content_hash = 'content-v1';
  testState.modelSample.tested_content_hash = 'content-v1';
  testState.publishModel.mockClear();
  testState.testModel.mockClear();
  testState.offlineModel.mockClear();
  testState.returnModelToDraft.mockClear();
  testState.getModel.mockClear();
  testState.getModelAssetDetail.mockClear();
  testState.getModelAssetDetail.mockImplementation(async (id: string) => ({
    ...testState.assetDetail,
    basic_info: { ...testState.modelSample, id },
  }));
});

test('renders model center metrics and basic asset detail', async () => {
  renderPage();
  expect(screen.getByText('模型资产中心')).toBeInTheDocument();
  expect((await screen.findAllByText('日前调度模型')).length).toBeGreaterThan(0);
  expect(screen.getAllByText('正式服务').length).toBeGreaterThan(0);
  expect(screen.getByText('试运行验收')).toBeInTheDocument();
  expect(screen.getByText('已发布，可被 API / Skill 调用')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: '查看' }));

  await waitFor(() => expect(screen.getByText('正式模型服务')).toBeInTheDocument());
  expect(screen.getByText('run_day_ahead_dispatch')).toBeInTheDocument();
}, 30000);

test('scenario URL filters the model list and resetting restores all models', async () => {
  testState.routeId = undefined;
  renderWithQueryClient(<MemoryRouter initialEntries={['/models?scenario=other&scene=其他场景']}><ModelCenterPage /></MemoryRouter>);
  await screen.findByText('其他场景');
  await waitFor(() => expect(screen.queryByText('日前调度模型', { exact: true })).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole('button', { name: /重\s*置/ }));
  expect(await screen.findByText('日前调度模型', { exact: true })).toBeInTheDocument();
});

test('renders semantic and generic model panels', () => {
  cleanup();
  render(<ModelSemanticPanel model={testState.modelSample} detail={testState.assetDetail} />);
  expect(screen.getByText('负荷')).toBeInTheDocument();
  expect(screen.getByText('电网功率')).toBeInTheDocument();

  cleanup();
  render(<ModelGenericPanel model={testState.modelSample} detail={testState.assetDetail} />);
  expect(screen.getByText('负荷平衡')).toBeInTheDocument();
  expect(screen.getByText('购电成本')).toBeInTheDocument();
}, 30000);

test('renders template-based unit commitment math from asset detail fallbacks', () => {
  cleanup();
  render(
    <ModelGenericPanel
      model={{
        ...testState.modelSample,
        id: 'MODEL-POWER-UNIT-COMMITMENT-DAY-AHEAD',
        name: '日前机组组合优化 Unit Commitment',
        template_id: 'unit_commitment_day_ahead',
        build_mode: 'template_based',
        problem_type: 'MILP',
        model_problem_type: 'MILP',
        generic_spec: {},
      }}
      detail={{
        constraints: [
          { constraint_id: 'power_balance', name: '功率平衡', expression: 'sum(unit_output[unit,time]) >= load_forecast[time]' },
          { constraint_id: 'reserve_margin', name: '备用约束', expression: 'sum(unit_max_output[unit]*unit_on[unit,time]) >= load_forecast[time]*(1+reserve_ratio)' },
        ],
        objective: {
          sense: 'minimize',
          terms: [{ term_id: 'total_cost_min', name: '总成本最小', expression: 'sum(fuel_cost[unit]*unit_output[unit,time])' }],
        },
      }}
    />,
  );
  expect(screen.getByText('功率平衡')).toBeInTheDocument();
  expect(screen.getByText('备用约束')).toBeInTheDocument();
  expect(screen.getByText('总成本最小')).toBeInTheDocument();
}, 30000);

test('renders component and runtime model panels', () => {
  cleanup();
  render(<ModelComponentPanel model={testState.modelSample} detail={testState.assetDetail} />);
  expect(screen.getByText('power_balance')).toBeInTheDocument();

  cleanup();
  render(<ModelRuntimePanel model={testState.modelSample} detail={testState.assetDetail} />);
  expect(screen.getByText('默认运行参数')).toBeInTheDocument();
}, 30000);

test('derives a readable runtime schema when a legacy asset only stores defaults', () => {
  cleanup();
  render(
    <ModelRuntimePanel
      model={{
        ...testState.modelSample,
        parameter_schema: {},
        semantic_spec: { parameters: [{ code: 'horizon', name: '调度时段数', dimension: [], required: true }] },
        parameters: { horizon: 4 },
      }}
      detail={{ parameter_schema: {}, parameters: { horizon: 4 } }}
    />,
  );
  expect(screen.getByText('此模型未单独保存运行参数 Schema')).toBeInTheDocument();
  expect(screen.getByText('调度时段数')).toBeInTheDocument();
  expect(screen.getAllByText('4').length).toBeGreaterThanOrEqual(1);
});

test('renders governance and history model panels', () => {
  cleanup();
  render(<ModelGovernancePanel model={testState.modelSample} detail={testState.assetDetail} />);
  expect(screen.getByText('结构 dry-run')).toBeInTheDocument();

  cleanup();
  render(<ModelHistoryPanel detail={testState.assetDetail} />);
  expect(screen.getByText('task_001')).toBeInTheDocument();
}, 30000);

test('runs model asset operations from list', async () => {
  testState.routeId = undefined;
  renderPage();
  expect((await screen.findAllByText('日前调度模型')).length).toBeGreaterThan(0);

  fireEvent.click(screen.getByRole('button', { name: /更多/ }));
  expect(screen.getByText('创建新版本并修改')).toBeInTheDocument();
  expect(screen.getByText('复制为独立模型')).toBeInTheDocument();
  fireEvent.click((await screen.findAllByText('验证运行（状态不变）')).at(-1) as HTMLElement);
  await waitFor(() => expect(testState.testModel).toHaveBeenCalledWith('model_001', { load: [10, 12] }));

  fireEvent.click(screen.getByRole('button', { name: /更多/ }));
  fireEvent.click((await screen.findAllByText('下线模型')).at(-1) as HTMLElement);
  fireEvent.click(await screen.findByRole('button', { name: '下线模型' }));
  await waitFor(() => expect(testState.offlineModel.mock.calls[0]?.[0]).toBe('model_001'));

  fireEvent.click(screen.getByRole('button', { name: /更多/ }));
  fireEvent.click((await screen.findAllByText('复制为独立模型')).at(-1) as HTMLElement);
  expect(navigate).toHaveBeenCalledWith('/models/create?mode=clone&source=model_001');
}, 60000);

test('promotes an unchanged trial baseline without repeating the solver test', async () => {
  testState.routeId = undefined;
  testState.modelSample.status = 'trial';
  testState.modelSample.published_at = undefined;
  renderPage();
  expect((await screen.findAllByText('日前调度模型')).length).toBeGreaterThan(0);

  fireEvent.click(screen.getByRole('button', { name: /更多/ }));
  expect(await screen.findByText('当前状态：试运行')).toBeInTheDocument();
  expect(screen.getByText('退回草稿并修改')).toBeInTheDocument();
  expect(screen.queryByText('下线模型')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('正式发布'));
  fireEvent.click(await screen.findByRole('button', { name: '正式发布' }));

  await waitFor(() => expect(testState.publishModel.mock.calls[0]?.[0]).toBe('model_001'));
  expect(testState.testModel).not.toHaveBeenCalled();
}, 30000);

test('returns an unpublished trial to draft before opening the editor', async () => {
  testState.routeId = undefined;
  testState.modelSample.status = 'trial';
  testState.modelSample.published_at = undefined;
  renderPage();
  expect((await screen.findAllByText('日前调度模型')).length).toBeGreaterThan(0);

  fireEvent.click(screen.getByRole('button', { name: /更多/ }));
  fireEvent.click(screen.getByText('退回草稿并修改'));
  fireEvent.click(await screen.findByRole('button', { name: '退回草稿' }));

  await waitFor(() => expect(testState.returnModelToDraft.mock.calls[0]?.[0]).toBe('model_001'));
  expect(navigate).toHaveBeenCalledWith('/models/model_001/edit');
}, 30000);

test('model detail follows route id changes and close returns to models', async () => {
  const view = renderPage();
  await waitFor(() => expect(testState.getModel).toHaveBeenCalledWith('model_001'));
  testState.routeId = 'model_002';
  view.rerender(<MemoryRouter><ModelCenterPage /></MemoryRouter>);
  await waitFor(() => expect(testState.getModel).toHaveBeenCalledWith('model_002'));
  expect(await screen.findByText('模型 B')).toBeInTheDocument();
  fireEvent.click(document.querySelector('.ant-drawer-close') as HTMLButtonElement);
  expect(navigate).toHaveBeenCalledWith('/models');
}, 30000);


test('preserves the selected template while searching and clones only that code', async () => {
  testState.routeId = undefined;
  renderPage();
  fireEvent.click(screen.getByRole('button', { name: '从模板克隆' }));
  const dialog = await screen.findByRole('dialog');
  const confirm = within(dialog).getByRole('button', { name: 'OK' });
  expect(confirm).toBeDisabled();
  expect(cloneTemplate).not.toHaveBeenCalled();

  const search = within(dialog).getByRole('textbox', { name: '搜索模板名称或编码' });
  fireEvent.change(search, { target: { value: 'day_ahead' } });
  const select = within(dialog).getByRole('combobox', { name: '选择内置模板' });
  if (select instanceof HTMLSelectElement) {
    fireEvent.change(select, { target: { value: 'day_ahead_dispatch' } });
  } else {
    fireEvent.mouseDown(select);
    fireEvent.click(await screen.findByText('日前调度模板 (day_ahead_dispatch)'));
  }
  expect(await screen.findByRole('group', { name: '已选模板：日前调度模板' })).toBeInTheDocument();
  fireEvent.change(search, { target: { value: 'no-match' } });
  expect(screen.getByRole('group', { name: '已选模板：日前调度模板' })).toBeInTheDocument();
  expect(confirm).toBeEnabled();
  fireEvent.click(confirm);
  await waitFor(() => expect(vi.mocked(cloneTemplate).mock.calls[0]?.[0]).toBe('day_ahead_dispatch'));
  await waitFor(() => expect(navigate).toHaveBeenCalledWith('/models/model_001'));
}, 30000);
