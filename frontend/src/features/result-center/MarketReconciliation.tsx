import { useState } from 'react';
import { Alert, Button, Input, Modal, Space, Table } from 'antd';
import { apiClient, requestErrorMessage, unwrap } from '../../api/client';

interface Hour { start: string; load_mwh: number; locked_contract_mwh: number; surplus_mwh: number; shortage_mwh: number; load_value_yuan: number }
interface Settlement { hourly: Hour[]; load_value_yuan: number; total_shortage_mwh: number; total_surplus_mwh: number }
const sample = {
  delivery_date: '2026-01-01', timezone: 'Asia/Shanghai', hours: 2,
  intervals: Array.from({length:8}, (_,i) => ({start: `2026-01-01T0${Math.floor(i/4)}:${String(i%4*15).padStart(2,'0')}:00+08:00`, load_mwh: i < 4 ? 20 : 30, price_yuan_per_mwh: [100,200,300,400][i%4]})),
  locked_positions: [0,1].map(i => ({start: `2026-01-01T0${i}:00:00+08:00`, contract_mwh:100})),
};
export function MarketReconciliation() {
  const [open, setOpen] = useState(false);
  const [raw, setRaw] = useState('');
  const [result, setResult] = useState<Settlement>();
  const [error, setError] = useState('');
  const [working,setWorking] = useState(false);
  async function run() {
    setWorking(true); setError(''); setResult(undefined);
    try { setResult(await unwrap<Settlement>(apiClient.post('/api/market/reconcile', JSON.parse(raw)))); }
    catch (e) { setError(requestErrorMessage(e)); }
    finally { setWorking(false); }
  }
  return <><Button onClick={() => setOpen(true)}>逐小时持仓对账</Button>
    <Modal open={open} title="逐小时持仓对账" width={850} onCancel={() => setOpen(false)} footer={null}>
      <p>导入每 15 分钟的电量、电价及已生效的逐小时持仓。负荷按原时段计价，持仓按原小时核对。</p>
      <Space><Button onClick={() => {setRaw(JSON.stringify(sample,null,2));setResult(undefined);setError('');}}>载入两小时示例</Button>
        <Button loading={working} disabled={!raw.trim()} onClick={run}>计算并核对</Button></Space>
      <Input.TextArea aria-label="量价和持仓 JSON" rows={7} value={raw} onChange={e => { setRaw(e.target.value); setResult(undefined); }} />
      {error && <Alert type="error" title={error}/>}
      {result && <><p>负荷电量按原时段计价合计 {result.load_value_yuan} 元，富余 {result.total_surplus_mwh} MWh，短缺 {result.total_shortage_mwh} MWh。</p>
        <Table size="small" pagination={false} rowKey="start" dataSource={result.hourly} columns={[
          {title:'时段起点',dataIndex:'start'}, {title:'负荷 MWh',dataIndex:'load_mwh'}, {title:'固定持仓 MWh',dataIndex:'locked_contract_mwh'},
          {title:'富余 MWh',dataIndex:'surplus_mwh'}, {title:'短缺 MWh',dataIndex:'shortage_mwh'}, {title:'负荷金额 元',dataIndex:'load_value_yuan'},
        ]}/></>}
    </Modal></>;
}
