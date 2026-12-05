import { Alert, Space } from 'antd';
import type { SolveResult } from '../../types/result';

export function QuadraticSolveStatus({ result }: { result?: SolveResult }) {
  if (result?.problem_type !== 'MIQP' || !['optimal', 'feasible'].includes(String(result.solver_status))) return null;
  const feasible = result.solver_status === 'feasible';
  return <Alert showIcon className="section-gap" type={feasible ? 'warning' : 'success'}
    title={feasible ? '有可行解，未证明最优' : '已在求解器容差内证明最优'}
    description={<Space wrap>
      <span>SCIP {String(result.solver_version ?? '—')}</span>
      <span>原目标值 {String(result.objective_value ?? '—')}</span>
      <span>最优界 {String(result.best_bound ?? '—')}</span>
      <span>SCIP Gap {typeof result.mip_gap === 'number' ? (result.mip_gap * 100).toPrecision(4) + '%' : '—'}</span>
      <span>停止原因 {String(result.termination_condition ?? '—')}</span>
    </Space>} />;
}
