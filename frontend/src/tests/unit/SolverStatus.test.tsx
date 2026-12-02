import { act, screen, waitFor } from '@testing-library/react';
import { beforeEach, vi } from 'vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { SettingsPage } from '../../pages/Settings/SettingsPage';
import { createTestQueryClient, renderWithQueryClient } from '../testUtils';

const probes = vi.hoisted(() => ({ wait: undefined as Promise<void> | undefined, failed: false, calls: 0 }));

vi.mock('../../api/client', () => ({
  apiClient: {
    get: vi.fn(async (endpoint: string) => {
      probes.calls += 1;
      await probes.wait;
      if (probes.failed && endpoint === '/api/health') throw new Error('connection refused');
      return {
      data: { ok: true, service: 'Power Semantic OR Platform', solver: 'HiGHS', highspy_installed: true, pyomo_installed: true },
      };
    }),
  },
  unwrap: vi.fn(async (request: Promise<{ data: unknown }>) => (await request).data),
}));

const solverStatus = vi.hoisted(() => ({
  value: {
    highs: { available: true, version: '1.7.0' },
    ipopt: { available: true, path: '/usr/local/bin/ipopt', version: 'Ipopt 3.14' },
  } as {
    highs: { available: boolean; version?: string | null };
    ipopt: { available: boolean; path?: string | null; version?: string | null; message?: string | null };
  },
}));

vi.mock('../../api/solvers', () => ({
  getSolverStatus: vi.fn(async () => solverStatus.value),
}));

beforeEach(() => {
  probes.wait = undefined;
  probes.failed = false;
  probes.calls = 0;
});

test('initial health checks never display an unavailable warning before probes finish', async () => {
  let finish!: () => void;
  probes.wait = new Promise<void>(resolve => { finish = resolve; });
  renderWithQueryClient(<SettingsPage variant="runtime" />);
  expect(screen.getAllByText('检查中').length).toBeGreaterThan(0);
  expect(screen.queryByText('后端接口当前不可用')).not.toBeInTheDocument();
  await act(async () => { finish(); });
  await waitFor(() => expect(screen.getAllByText('在线').length).toBeGreaterThan(0));
  expect(screen.queryByText('后端接口当前不可用')).not.toBeInTheDocument();
});

test('a confirmed failed backend probe still shows the unavailable warning', async () => {
  probes.failed = true;
  renderWithQueryClient(<SettingsPage variant="runtime" />);
  expect(await screen.findByText('后端接口当前不可用')).toBeInTheDocument();
});

test('returning within thirty seconds reuses the last health result', async () => {
  const client = createTestQueryClient();
  client.setDefaultOptions({ queries: { retry: false, gcTime: 60000 } });
  const result = renderWithQueryClient(<QueryClientProvider client={client}><SettingsPage variant="runtime" /></QueryClientProvider>);
  await waitFor(() => expect(screen.getAllByText('在线').length).toBeGreaterThan(0));
  const calls = probes.calls;
  result.rerender(<QueryClientProvider client={client}><div /></QueryClientProvider>);
  result.rerender(<QueryClientProvider client={client}><SettingsPage variant="runtime" /></QueryClientProvider>);
  expect(screen.queryByText('检查中')).not.toBeInTheDocument();
  expect(screen.queryByText('后端接口当前不可用')).not.toBeInTheDocument();
  expect(probes.calls).toBe(calls);
});

test('求解器状态页面展示 HiGHS 和 Ipopt 状态', async () => {
  renderWithQueryClient(<SettingsPage variant="runtime" />);

  expect(await screen.findByText('HiGHS 状态')).toBeInTheDocument();
  expect(screen.getByText('Ipopt 路径')).toBeInTheDocument();
  expect(await screen.findByText('/usr/local/bin/ipopt')).toBeInTheDocument();
  expect(screen.getByText('Ipopt 3.14')).toBeInTheDocument();
});

test('Ipopt 不可用时展示明确提示', async () => {
  solverStatus.value = {
    highs: { available: true, version: '1.7.0' },
    ipopt: { available: false, path: null, version: null, message: 'Ipopt executable not found. NLP solving is unavailable.' },
  };

  renderWithQueryClient(<SettingsPage variant="runtime" />);

  expect(await screen.findByText('Ipopt executable not found. NLP solving is unavailable.')).toBeInTheDocument();
  expect(screen.getByText('Ipopt 状态').closest('tr')).toHaveTextContent('不可用');
  expect(screen.queryByText('Ipopt 不可用', { exact: true })).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getAllByText(/HiGHS 可用 \/ Ipopt 不可用/).length).toBeGreaterThan(0));
});
