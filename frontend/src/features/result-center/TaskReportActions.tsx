import { Alert, Button, Input, Space, Tag } from 'antd';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient, requestErrorMessage, unwrap } from '../../api/client';

interface Report {
  id: string; task_id: string; revision: number; status: 'pending' | 'approved' | 'rejected'; author: string; can_review?: boolean; can_resubmit?: boolean;
  events?: Array<{ action: string; actor: string; timestamp: string; comment: string }>;
}
const stateText = { pending: '待复核', approved: '已签署归档', rejected: '已退回' };

export async function downloadReport(id: string, format: 'docx' | 'json') {
  const response = await apiClient.get<Blob>(`/api/reports/${id}/download`, { params: { format }, responseType: 'blob' });
  const url = URL.createObjectURL(response.data);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${id}.${format}`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function TaskReportActions({ taskId }: { taskId: string }) {
  const qc = useQueryClient();
  const [comment, setComment] = useState('');
  const queryKey = ['task-report', taskId];
  const query = useQuery({ queryKey, queryFn: () => unwrap<Report | null>(apiClient.get(`/api/tasks/${taskId}/report`)) });
  const report = query.data;
  const save = useMutation({
    mutationFn: (action: 'submit' | 'approve' | 'reject') => action === 'submit'
      ? unwrap<Report>(apiClient.post(`/api/tasks/${taskId}/report`, { comment }))
      : unwrap<Report>(apiClient.post(`/api/reports/${report!.id}/decision`, { decision: action, comment })),
    onSuccess: row => { qc.setQueryData(queryKey, row); qc.invalidateQueries({ queryKey: ['report-archive'] }); setComment(''); },
  });
  const file = useMutation({ mutationFn: (format: 'docx' | 'json') => downloadReport(report!.id, format) });
  if (query.isError) return <Alert type="error" title={requestErrorMessage(query.error)} action={<Button onClick={() => query.refetch()}>重试</Button>} />;
  if (query.isPending) return <span>正在读取报告记录</span>;
  return <Space orientation="vertical" style={{width:'100%'}}>
    {report && <div><Tag>{stateText[report.status]}</Tag>第 {report.revision} 版 · {report.author}</div>}
    {(!report || report.status === 'rejected' || report.can_resubmit || report.can_review) &&
      <Input aria-label="复核说明" value={comment} maxLength={2000} placeholder="提交或复核说明" onChange={e => setComment(e.target.value)} />}
    <Space wrap>
      {(!report || report.status === 'rejected' || report.can_resubmit) && <Button type="primary" loading={save.isPending} onClick={() => save.mutate('submit')}>生成报告并提交复核</Button>}
      {report && <><Button onClick={() => file.mutate('docx')}>下载 Word 报告</Button><Button onClick={() => file.mutate('json')}>下载复算数据</Button></>}
      {report?.can_review && <><Button type="primary" loading={save.isPending} onClick={() => save.mutate('approve')}>签署归档</Button>
        <Button disabled={!comment.trim()} onClick={() => save.mutate('reject')}>退回复核</Button></>}
    </Space>
    {report?.events?.map((e,i) => <small key={i}>{e.timestamp} · {e.actor} · {e.action} {e.comment}</small>)}
    {(save.isError || file.isError) && <Alert type="error" title={requestErrorMessage(save.error || file.error)} />}
  </Space>;
}

export function ReportArchive() {
  const rows = useQuery({ queryKey: ['report-archive'], queryFn: () => unwrap<Report[]>(apiClient.get('/api/reports/archive')) });
  const file = useMutation({ mutationFn: ({ id, format }: { id:string; format:'docx'|'json' }) => downloadReport(id,format) });
  if (rows.isError) return <Alert type="error" title={requestErrorMessage(rows.error)} />;
  if (!rows.data?.length) return <p>暂无已签署报告</p>;
  return <Space orientation="vertical">{rows.data.map(r => <Space key={r.id} wrap>
    <span>{r.task_id} · 第 {r.revision} 版 · {r.author}</span>
    <Button onClick={() => file.mutate({id:r.id,format:'docx'})}>下载已签署报告</Button>
    <Button onClick={() => file.mutate({id:r.id,format:'json'})}>下载复算数据</Button>
  </Space>)}{file.isError && <Alert type="error" title={requestErrorMessage(file.error)} />}</Space>;
}
