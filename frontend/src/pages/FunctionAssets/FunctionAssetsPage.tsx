import { ContextNote } from '../../components/ContextNote';
import { MoreOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, Collapse, Descriptions, Drawer, Dropdown, Form, Input, InputNumber, Row, Segmented, Select, Space, Tag, Typography, Upload, message } from 'antd';
import { ResizableTable as Table } from '../../components/ResizableTable';
import { useMemo, useState } from 'react';
import { LazyEChart } from '../../components/LazyEChart';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { checkFunctionAssetApiReady, createFunctionAsset, getFunctionAsset, getFunctionAssets, importFunctionAssetCsv, previewFunctionAsset, updateFunctionAsset, validateFunctionAsset } from '../../api/functionAssets';
import { PageHeader } from '../../components/PageHeader';
import { StatusTag } from '../../components/StatusTag';
import { MetricCard, MetricGrid } from '../../components/WorkspaceUI';
import type { FunctionAsset, FunctionAssetPreview, FunctionAssetValidation } from '../../types/functionAsset';

type ManualPoint = { key: string; x: number; y: number; z?: number };

const samplePoints1d = [[0, 0], [100, 20], [200, 45]];
const samplePoints2d = [[0, 0, 1], [10, 0, 21], [0, 10, 31], [10, 10, 51]];
const sampleCsv1d = 'storage,level\n1000,245.0\n1200,246.3\n1500,248.1\n';
const sampleCsv2d = 'flow,head,power\n0,0,1\n10,0,21\n0,10,31\n10,10,51\n';

function pointText(points?: number[][]) {
  return JSON.stringify(points || [], null, 2);
}

function pointRows(points?: number[][]): ManualPoint[] {
  return (points || []).map((point, index) => ({
    key: `point_${index}`,
    x: Number(point[0]),
    y: Number(point[1]),
    z: point[2] === undefined ? undefined : Number(point[2]),
  }));
}

function parsePointText(raw: string): ManualPoint[] {
  if (!raw.trim()) return [];
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .map((point, index) => Array.isArray(point)
      ? { key: `json_${index}`, x: Number(point[0]), y: Number(point[1]), z: point[2] === undefined ? undefined : Number(point[2]) }
      : { key: `json_${index}`, x: Number(point.x), y: Number(point.y), z: point.z === undefined ? undefined : Number(point.z) })
    .filter(point => Number.isFinite(point.x) && Number.isFinite(point.y));
}

function parseCsvRows(csvText: string) {
  const lines = csvText.trim().split(/\r?\n/).filter(Boolean);
  if (!lines.length) return { fields: [] as string[], rows: [] as Record<string, string>[] };
  const fields = lines[0].split(',').map(item => item.trim()).filter(Boolean);
  const rows = lines.slice(1, 21).map(line => {
    const values = line.split(',');
    return Object.fromEntries(fields.map((field, index) => [field, values[index]?.trim() || '']));
  });
  return { fields, rows };
}

function pickRecommendedFields(fields: string[], type: FunctionAsset['function_type']) {
  if (!fields.length) return { x_field: undefined, y_field: undefined, z_field: undefined };
  const lower = new Map(fields.map(field => [field.toLowerCase(), field]));
  const first = (...names: string[]) => names.map(name => lower.get(name)).find(Boolean);
  return {
    x_field: first('x', 'flow', 'storage', 'volume') || fields[0],
    y_field: first('y', 'head', 'level') || fields[1],
    z_field: type === 'piecewise_2d' ? first('z', 'power', 'value') || fields[2] : undefined,
  };
}

function validationColor(status?: string) {
  if (status === 'invalid') return 'red';
  if (status === 'warning') return 'orange';
  return 'green';
}

function validationText(status?: string) {
  if (status === 'invalid') return '异常';
  if (status === 'warning') return '有警告';
  return '正常';
}

function functionTypeText(type?: string) {
  if (type === 'piecewise_2d') return '二维曲面';
  if (type === 'piecewise_1d') return '一维曲线';
  return type || '-';
}

const solveStrategyInfo: Record<string, { label: string; description: string }> = {
  display_only: { label: '仅展示', description: '只用于查看和诊断，不生成求解约束，也不参与模型求解。' },
  convex_combination_lp: { label: '严格分段 MILP（旧编码）', description: '实际执行 segment_binary，通过二进制变量选择相邻分段，严格贴合一维折线。' },
  segment_binary: { label: 'MILP 分段', description: '用二进制变量选择相邻分段，严格按一维 PWL 曲线求解，但会引入 MILP 二进制变量。' },
  sos2: { label: '严格分段 MILP（SOS2 等价）', description: 'HiGHS 路径编译为等价的分段二进制 MILP。' },
  binary_segment_milp: { label: 'MILP 分段（兼容值）', description: '历史兼容编码，语义等同于 MILP 分段；新资产建议使用 segment_binary。' },
  convex_hull_lp_approx: { label: 'LP 凸包近似', description: '对二维曲面使用 LP 凸包近似，不保证精确落在原始曲面三角片上。' },
  triangulated_milp_exact: { label: 'MILP 三角剖分', description: '用二进制变量选择二维曲面的三角片，精确表达三角剖分 PWL，但会增加 MILP 规模。' },
};

function functionStatusText(value: string) {
  return ({ draft: '草稿', published: '已发布', trial: '试运行', active: '启用' } as Record<string, string>)[value] || value;
}

export function solveStrategyText(strategy?: string) {
  const raw = String(strategy || '');
  return solveStrategyInfo[raw]?.label || raw || '-';
}

export function solveStrategyDescription(strategy?: string) {
  const raw = String(strategy || '');
  return solveStrategyInfo[raw]?.description || '请先选择一个求解策略。';
}

function strategyOptions(type: FunctionAsset['function_type'], current?: string) {
  const base = type === 'piecewise_2d'
    ? ['display_only', 'triangulated_milp_exact', 'convex_hull_lp_approx']
    : ['display_only', 'segment_binary', 'sos2'];
  const values = current && !base.includes(current) ? [...base, current] : base;
  return values.map(value => ({ value, label: solveStrategyText(value) }));
}

function StrategyHelp({ strategy }: { strategy?: string }) {
  const raw = String(strategy || '');
  return (
    <ContextNote
      className="strategy-help"
      title={`${solveStrategyText(raw)} · ${raw || '未选择'}`}
      description={solveStrategyDescription(raw)}
    />
  );
}

function saveErrorText(error: unknown) {
  const detail = (error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  if (typeof detail === 'string' && detail.trim()) return detail;
  if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
    const record = detail as Record<string, unknown>;
    const errors = record.validation_errors || record.errors;
    if (Array.isArray(errors)) {
      const reasons = errors.filter(item => item && typeof item === 'object').map(item => {
        const field = item.field ? `${validationFieldText(item.field)}：` : '';
        return item.message || item.error ? `${field}${validationMessageText(item.message || item.error)}` : '';
      }).filter(Boolean);
      if (reasons.length) return reasons.join('；');
    }
    if (typeof record.message === 'string' && record.message.trim()) return record.message;
  }
  return '请确认 FastAPI 后端已启动且版本为最新';
}

function validationList(items?: Array<Record<string, unknown>>) {
  const rows = (items || []).map((item, index) => ({
    key: `${String(item.field || 'item')}-${index}`,
    field: validationFieldText(item.field),
    message: validationMessageText(item.message || item.error),
    actual: item.actual,
    expected: item.expected,
  }));
  if (!rows.length) return null;
  return (
    <ul style={{ margin: 0, paddingLeft: 18 }}>
      {rows.map(row => (
        <li key={row.key}>
          <Typography.Text strong>{row.field}</Typography.Text>
          <span>：{row.message}</span>
          {row.actual !== undefined && <span>；当前值 {formatValidationActual(row.actual)}</span>}
          {row.expected !== undefined && <span>；期望 {formatValidationActual(row.expected)}</span>}
        </li>
      ))}
    </ul>
  );
}

function validationFieldText(value: unknown) {
  const map: Record<string, string> = {
    points: '曲线点',
    points_2d: '二维曲面点',
    triangles: '三角剖分',
    solve_strategy: '求解策略',
    monotonicity: '单调性',
  };
  const text = String(value || '字段');
  return map[text] || text;
}

function validationMessageText(value: unknown) {
  const map: Record<string, string> = {
    'regular grid has missing points': '规则网格点不完整。当前二维曲面仍可按已提供三角形参与求解；如果想按完整规则网格自动三角剖分，请补齐缺失的 x/y 组合。',
    'non-grid scattered 2D points require user-provided triangles for solve participation': '非规则散点需要提供三角形索引，才能参与求解。',
    'piecewise_2d requires at least three [x, y, z] points': '二维曲面至少需要 3 个 [x, y, z] 点。',
    'duplicate (x,y) point is not allowed': '不允许重复的 (x, y) 点。',
    'convex_hull_lp_approx is not an exact representation for general 2D surfaces': '凸包 LP 近似不能精确表示一般二维曲面。',
    '2D PWL point count exceeds the default recommended limit of 200': '二维 PWL 点数超过默认建议上限 200。',
    '2D PWL triangle count exceeds the default recommended limit of 400': '二维 PWL 三角形数量超过默认建议上限 400。',
  };
  const text = String(value || '请检查该字段配置');
  return map[text] || text;
}

function formatValidationActual(value: unknown) {
  if (Array.isArray(value)) {
    return value.map(item => Array.isArray(item) ? `(${item.join(', ')})` : String(item)).join('、');
  }
  return String(value);
}

function schemaName(asset: FunctionAsset, kind: 'input' | 'output', index = 0) {
  if (kind === 'input') {
    const field = asset.input_schema?.[index];
    return String(field?.name || field?.code || (index === 0 ? 'x' : 'y'));
  }
  return String(asset.output_schema?.name || asset.output_schema?.code || 'z');
}

type CurveChartMode = 'curve' | 'segments';

function curveChartOption(asset: FunctionAsset, preview: FunctionAssetPreview | undefined, mode: CurveChartMode) {
  const originalPoints = (asset.points || []).map(point => [Number(point[0]), Number(point[1])]);
  const previewPoints = (preview?.values || []).map(point => [Number(point.x), Number(point.y)]);
  const xName = schemaName(asset, 'input');
  const yName = schemaName(asset, 'output');
  const segments = originalPoints.slice(0, -1).map((start, index) => {
    const end = originalPoints[index + 1];
    const slope = end[0] === start[0] ? null : (end[1] - start[1]) / (end[0] - start[0]);
    return { index, start, end, slope, midpoint: [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2] };
  });
  const segmentColors = ['#1769d2', '#00a6a6', '#6c63d9', '#f28c28', '#2f9e64', '#d0568c'];
  const gradient = { type: 'linear', x: 0, y: 0, x2: 1, y2: 0, colorStops: [{ offset: 0, color: '#2468d8' }, { offset: 0.52, color: '#18a6b8' }, { offset: 1, color: '#31b77a' }] };
  const mainSeries = mode === 'curve' ? [{
    name: '原始曲线',
    type: 'line',
    data: originalPoints,
    showSymbol: false,
    smooth: false,
    lineStyle: { width: 3, color: gradient, shadowBlur: 8, shadowColor: 'rgba(31, 112, 190, 0.22)' },
    areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: 'rgba(42, 153, 180, 0.24)' }, { offset: 1, color: 'rgba(42, 153, 180, 0.015)' }] } },
    z: 2,
  }] : segments.map((segment, index) => ({
    name: `分段 S${index + 1}`,
    type: 'line',
    data: [segment.start, segment.end],
    showSymbol: false,
    smooth: false,
    lineStyle: { width: 3, color: segmentColors[index % segmentColors.length] },
    emphasis: { lineStyle: { width: 5, shadowBlur: 10, shadowColor: `${segmentColors[index % segmentColors.length]}66` } },
    z: 2,
  }));
  return {
    animationDuration: 500,
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'cross', lineStyle: { color: '#7f96ad', type: 'dashed' }, label: { backgroundColor: '#183b5b' } },
      borderWidth: 0,
      backgroundColor: 'rgba(10, 31, 55, 0.94)',
      textStyle: { color: '#fff' },
      formatter: (params: Array<{ data?: number[]; seriesName?: string }>) => {
        const current = params.find(item => Array.isArray(item.data));
        if (!current?.data) return '';
        return `<strong>${current.seriesName || '曲线数据'}</strong><br/>${xName}：${current.data[0]}<br/>${yName}：${current.data[1]}`;
      },
    },
    grid: { top: 22, left: 64, right: 28, bottom: 58, containLabel: true },
    xAxis: {
      type: 'value',
      scale: true,
      name: xName,
      nameLocation: 'middle',
      nameGap: 32,
      axisLine: { lineStyle: { color: '#8ba0b8' } },
      axisTick: { lineStyle: { color: '#8ba0b8' } },
      splitLine: { lineStyle: { color: '#e7eef6', type: 'dashed' } },
    },
    yAxis: {
      type: 'value',
      scale: true,
      name: yName,
      nameLocation: 'middle',
      nameGap: 44,
      axisLine: { lineStyle: { color: '#8ba0b8' } },
      axisTick: { lineStyle: { color: '#8ba0b8' } },
      splitLine: { lineStyle: { color: '#e7eef6', type: 'dashed' } },
    },
    dataZoom: [{ type: 'inside', xAxisIndex: 0, filterMode: 'none' }, { type: 'inside', yAxisIndex: 0, filterMode: 'none' }],
    series: [
      ...mainSeries,
      previewPoints.length ? {
        name: '预览插值',
        type: 'line',
        data: previewPoints,
        showSymbol: false,
        lineStyle: { width: 2, type: 'dashed', color: '#ff8a34' },
        z: 3,
      } : undefined,
      {
        name: '原始断点',
        type: 'scatter',
        data: originalPoints,
        symbolSize: 10,
        itemStyle: { color: '#fff', borderColor: '#1e5f9f', borderWidth: 2.5, shadowBlur: 6, shadowColor: 'rgba(21, 73, 126, 0.28)' },
        emphasis: { scale: 1.5, itemStyle: { color: '#eaf5ff', borderColor: '#ff7a45', borderWidth: 3 } },
        z: 5,
      },
      mode === 'segments' ? {
        name: '分段斜率',
        type: 'scatter',
        data: segments.map(segment => ({ value: segment.midpoint, segment })),
        symbolSize: 6,
        itemStyle: { color: 'transparent', borderColor: 'transparent' },
        label: {
          show: true,
          position: 'top',
          distance: 9,
          formatter: (params: { data?: { segment?: { index: number; slope: number | null } } }) => {
            const segment = params.data?.segment;
            if (!segment) return '';
            return `S${segment.index + 1}  k=${segment.slope === null ? '∞' : Number(segment.slope.toPrecision(4))}`;
          },
          color: '#365b7f',
          fontSize: 11,
          fontWeight: 650,
          padding: [4, 7],
          borderRadius: 5,
          backgroundColor: 'rgba(255, 255, 255, 0.92)',
          borderColor: '#d7e4f0',
          borderWidth: 1,
        },
        tooltip: { show: false },
        z: 6,
      } : undefined,
    ].filter(Boolean),
  };
}

type SurfaceChartMode = 'surface' | 'mesh';

function surfaceChartOption(asset: FunctionAsset, preview: FunctionAssetPreview | undefined, previewInput: { x: number; y: number }, mode: SurfaceChartMode) {
  const points = asset.points_2d || [];
  const triangles = asset.triangles || [];
  const zValues = points.map(point => Number(point[2])).filter(Number.isFinite);
  const previewTriangleKey = preview?.triangle?.slice().sort((a, b) => a - b).join('-');
  const triangleData = triangles.flatMap((triangle, triangleIndex) => {
    const vertices = triangle.map(index => points[index]).filter(Boolean);
    if (vertices.length !== 3) return [];
    const values = vertices.map(vertex => Number(vertex[2]));
    const selected = triangle.slice().sort((a, b) => a - b).join('-') === previewTriangleKey;
    return [[
      Number(vertices[0][0]), Number(vertices[0][1]),
      Number(vertices[1][0]), Number(vertices[1][1]),
      Number(vertices[2][0]), Number(vertices[2][1]),
      values.reduce((sum, value) => sum + value, 0) / 3,
      triangleIndex,
      values[0], values[1], values[2],
      selected ? 1 : 0,
    ]];
  });
  const xName = schemaName(asset, 'input', 0);
  const yName = schemaName(asset, 'input', 1);
  const zName = schemaName(asset, 'output');
  return {
    animationDuration: 500,
    tooltip: {
      trigger: 'item',
      confine: true,
      borderWidth: 0,
      backgroundColor: 'rgba(10, 31, 55, 0.94)',
      textStyle: { color: '#fff' },
      formatter: (params: { seriesName?: string; data?: number[] }) => {
        const data = params.data;
        if (!data) return '';
        if (params.seriesName === '插值结果') {
          return `<strong>插值结果</strong><br/>${xName}：${data[0]}<br/>${yName}：${data[1]}<br/>${zName}：${data[2]}`;
        }
        if (params.seriesName === '采样点') return `${xName}：${data[0]}<br/>${yName}：${data[1]}<br/>${zName}：${data[2]}`;
        const zMin = Math.min(data[8], data[9], data[10]);
        const zMax = Math.max(data[8], data[9], data[10]);
        return `<strong>三角面片 #${data[7] + 1}</strong><br/>平均 ${zName}：${data[6].toFixed(3)}<br/>数值范围：${zMin.toFixed(3)} – ${zMax.toFixed(3)}`;
      },
    },
    visualMap: zValues.length ? {
      show: mode === 'surface',
      min: Math.min(...zValues),
      max: Math.max(...zValues),
      dimension: 6,
      seriesIndex: 0,
      orient: 'horizontal',
      left: 'center',
      bottom: 2,
      itemWidth: 14,
      itemHeight: 150,
      text: [`高 ${zName}`, `低 ${zName}`],
      textGap: 8,
      calculable: false,
      inRange: { color: ['#2356d8', '#18a0c9', '#29c48a', '#f2c94c', '#f06b45'] },
    } : undefined,
    grid: { top: 20, left: 62, right: 26, bottom: mode === 'surface' ? 72 : 48, containLabel: true },
    xAxis: {
      type: 'value',
      name: xName,
      nameLocation: 'middle',
      nameGap: 30,
      axisLine: { lineStyle: { color: '#8ba0b8' } },
      splitLine: { lineStyle: { color: '#e8eef6', type: 'dashed' } },
    },
    yAxis: {
      type: 'value',
      name: yName,
      nameLocation: 'middle',
      nameGap: 42,
      axisLine: { lineStyle: { color: '#8ba0b8' } },
      splitLine: { lineStyle: { color: '#e8eef6', type: 'dashed' } },
    },
    dataZoom: [{ type: 'inside', xAxisIndex: 0, filterMode: 'none' }, { type: 'inside', yAxisIndex: 0, filterMode: 'none' }],
    series: [
      {
        name: '曲面面片',
        type: 'custom',
        coordinateSystem: 'cartesian2d',
        clip: true,
        dimensions: ['x1', 'y1', 'x2', 'y2', 'x3', 'y3', 'z', 'triangle', 'z1', 'z2', 'z3', 'selected'],
        encode: { x: [0, 2, 4], y: [1, 3, 5], tooltip: [6, 7, 8, 9, 10] },
        renderItem: (_params: unknown, api: { value: (dimension: number) => unknown; coord: (value: number[]) => number[]; visual: (key: string) => unknown }) => {
          const selected = Number(api.value(11)) === 1;
          const polygonPoints = [
            api.coord([Number(api.value(0)), Number(api.value(1))]),
            api.coord([Number(api.value(2)), Number(api.value(3))]),
            api.coord([Number(api.value(4)), Number(api.value(5))]),
          ];
          return {
            type: 'polygon',
            shape: { points: polygonPoints },
            style: {
              fill: mode === 'surface' ? String(api.visual('color')) : 'rgba(48, 112, 210, 0.05)',
              stroke: selected ? '#ff7a45' : mode === 'surface' ? 'rgba(255, 255, 255, 0.68)' : '#527dab',
              lineWidth: selected ? 3 : mode === 'surface' ? 1.2 : 1.5,
              opacity: selected ? 1 : mode === 'surface' ? 0.9 : 0.82,
              shadowBlur: selected ? 14 : 0,
              shadowColor: selected ? 'rgba(255, 122, 69, 0.45)' : 'transparent',
            },
            emphasis: {
              style: { stroke: '#1677ff', lineWidth: 3, opacity: 1, shadowBlur: 12, shadowColor: 'rgba(22, 119, 255, 0.35)' },
            },
          };
        },
        data: triangleData,
        z: 1,
      },
      {
        name: '采样点',
        type: 'scatter',
        clip: true,
        data: points.map(point => [Number(point[0]), Number(point[1]), Number(point[2])]),
        symbolSize: mode === 'surface' ? 7 : 9,
        itemStyle: { color: '#ffffff', borderColor: '#234f86', borderWidth: 2, shadowBlur: 4, shadowColor: 'rgba(15, 55, 95, 0.24)' },
        emphasis: { scale: 1.6 },
        z: 3,
      },
      preview?.status ? {
        name: '插值结果',
        type: 'scatter',
        clip: true,
        data: [[preview.x ?? previewInput.x, preview.y ?? previewInput.y, preview.z ?? '-']],
        symbol: 'pin',
        symbolSize: 48,
        itemStyle: { color: preview.status === 'inside_domain' ? '#ff7a45' : '#ff4d4f', borderColor: '#fff', borderWidth: 2, shadowBlur: 10, shadowColor: 'rgba(255, 122, 69, 0.42)' },
        label: { show: true, formatter: preview.z === undefined ? '' : Number(preview.z).toFixed(2), color: '#fff', fontSize: 10, fontWeight: 700 },
        z: 5,
      } : undefined,
    ],
  };
}

function is2d(asset?: FunctionAsset) {
  return asset?.function_type === 'piecewise_2d';
}

function boolText(value: unknown) {
  if (value === true || value === 'true') return '是';
  if (value === false || value === 'false') return '否';
  return String(value ?? '-');
}

function triangulationStatusText(value: unknown) {
  const map: Record<string, string> = {
    provided: '已提供三角剖分',
    auto_grid_triangulated: '规则网格自动三角剖分',
    missing: '缺少三角剖分',
    failed: '三角剖分失败',
  };
  const text = String(value || '-');
  return map[text] || text;
}

function generatedId(type: FunctionAsset['function_type']) {
  const prefix = type === 'piecewise_2d' ? 'surface' : 'curve';
  return `${prefix}_${Date.now()}`;
}

export function FunctionAssetsPage() {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<FunctionAsset | undefined>();
  const [conflict, setConflict] = useState<FunctionAsset | undefined>();
  const [editing, setEditing] = useState(false);
  const [editingType, setEditingType] = useState<FunctionAsset['function_type']>('piecewise_1d');
  const [importing, setImporting] = useState(false);
  const [importType, setImportType] = useState<FunctionAsset['function_type']>('piecewise_1d');
  const [validation, setValidation] = useState<FunctionAssetValidation | undefined>();
  const [preview, setPreview] = useState<FunctionAssetPreview | undefined>();
  const [importCsvText, setImportCsvText] = useState('');
  const [manualPoints, setManualPoints] = useState<ManualPoint[]>([]);
  const [pastePointsText, setPastePointsText] = useState('');
  const [previewInput, setPreviewInput] = useState({ x: 5, y: 5 });
  const [surfaceChartMode, setSurfaceChartMode] = useState<SurfaceChartMode>('surface');
  const [curveChartMode, setCurveChartMode] = useState<CurveChartMode>('curve');
  const [form] = Form.useForm();
  const [importForm] = Form.useForm();
  const list = useQuery({ queryKey: ['function-assets'], queryFn: getFunctionAssets });
  const rows = list.data || [];
  const importPreview = useMemo(() => parseCsvRows(importCsvText), [importCsvText]);

  const usedCount = rows.filter(item => (item.referenced_by || []).length > 0).length;
  const oneDimCount = rows.filter(item => item.function_type === 'piecewise_1d').length;
  const twoDimCount = rows.filter(item => item.function_type === 'piecewise_2d').length;
  const invalidCount = rows.filter(item => item.validation_status === 'invalid').length;

  const done = (text: string) => {
    if (import.meta.env.MODE !== 'test') message.success(text);
    qc.invalidateQueries({ queryKey: ['function-assets'] });
  };

  const save = useMutation({
    mutationFn: async (values: Record<string, unknown>) => {
      const apiReady = await checkFunctionAssetApiReady();
      if (!apiReady) {
        throw new Error('function_asset_api_not_ready');
      }
      const functionType = String(values.function_type || editingType || 'piecewise_1d') as FunctionAsset['function_type'];
      const payload: Partial<FunctionAsset> & Record<string, unknown> = {
        ...values,
        function_type: functionType,
        input_schema: functionType === 'piecewise_2d'
          ? [
              { code: 'x', name: values.x_name || 'x', unit: values.x_unit || '', type: 'number' },
              { code: 'y', name: values.y_name || 'y', unit: values.y_unit || '', type: 'number' },
            ]
          : [{ code: 'x', name: values.x_name || 'x', unit: values.x_unit || '', type: 'number' }],
        output_schema: { code: functionType === 'piecewise_2d' ? 'z' : 'y', name: values.z_name || (functionType === 'piecewise_2d' ? 'z' : 'y'), unit: values.z_unit || '', type: 'number' },
        points: functionType === 'piecewise_2d' ? [] : manualPoints.map(point => [Number(point.x), Number(point.y)]),
        points_2d: functionType === 'piecewise_2d' ? manualPoints.map(point => [Number(point.x), Number(point.y), Number(point.z)]) : [],
      };
      delete payload.points_json;
      delete payload.x_name;
      delete payload.x_unit;
      delete payload.y_name;
      delete payload.y_unit;
      delete payload.z_name;
      delete payload.z_unit;
      return selected?.function_id ? updateFunctionAsset(selected.function_id, { ...payload, expected_revision: selected.revision, expected_content_hash: selected.content_hash }) : createFunctionAsset(payload);
    },
    onSuccess: asset => {
      setConflict(undefined);
      setSelected(undefined);
      setEditing(false);
      done('函数资产已保存');
    },
    onError: async error => {
      if ((error as { response?: { status?: number } }).response?.status === 409 && selected) {
        try { setConflict(await getFunctionAsset(selected.function_id)); } catch { /* Keep the local edit if the refresh also fails. */ }
      }
      message.error(`函数资产保存失败：${saveErrorText(error)}`);
    },
  });

  const importCsv = useMutation({
    mutationFn: (values: Record<string, unknown>) => importFunctionAssetCsv({ ...values, function_type: importType }),
    onSuccess: asset => {
      setSelected(asset);
      setImporting(false);
      done('CSV 已导入为函数资产');
    },
  });

  const validate = useMutation({
    mutationFn: (asset: FunctionAsset) => validateFunctionAsset(asset.function_id, asset),
    onSuccess: result => setValidation(result),
  });

  const runPreview = useMutation({
    mutationFn: (asset: FunctionAsset) => previewFunctionAsset(asset.function_id, is2d(asset) ? previewInput : undefined),
    onSuccess: setPreview,
    onError: error => message.error(String(error)),
  });

  const previewColumns = useMemo(() => [{ title: 'x', dataIndex: 'x' }, { title: 'y', dataIndex: 'y' }], []);

  const validatePointCount = (type: FunctionAsset['function_type']) => {
    if (type === 'piecewise_2d') {
      if (manualPoints.length < 3) {
        message.warning('二维曲面至少需要 3 个点，规则网格建议至少 4 个点。');
        return false;
      }
      if (manualPoints.some(point => !Number.isFinite(point.z))) {
        message.warning('二维曲面每个点都必须包含 z 值。');
        return false;
      }
      return true;
    }
    if (manualPoints.length < 2) {
      message.warning('一维曲线至少需要 2 个点。');
      return false;
    }
    return true;
  };

  const submitAsset = (values: Record<string, unknown>) => {
    const type = String(values.function_type || editingType) as FunctionAsset['function_type'];
    if (!validatePointCount(type)) return;
    save.mutate(values);
  };

  const submitCsv = (values: Record<string, unknown>) => {
    if (!String(values.csv_text || '').trim()) {
      message.warning('请上传 CSV 文件或粘贴 CSV 内容');
      return;
    }
    importCsv.mutate(values);
  };

  const applyPastedPoints = () => {
    const parsed = pastePointsText.trim().split(/\r?\n/).map((line, index) => {
      const [x, y, z] = line.split(/[\t,\s]+/).filter(Boolean);
      return { key: `paste_${Date.now()}_${index}`, x: Number(x), y: Number(y), z: z === undefined ? undefined : Number(z) };
    }).filter(row => Number.isFinite(row.x) && Number.isFinite(row.y));
    if (!parsed.length) {
      message.warning('未识别到有效点，请粘贴 x/y 或 x/y/z 数据');
      return;
    }
    setManualPoints(parsed);
    form.setFieldValue('points_json', pointText(parsed.map(point => editingType === 'piecewise_2d' ? [point.x, point.y, point.z ?? 0] : [point.x, point.y])));
    setPastePointsText('');
  };

  const setCommonFormValues = (type: FunctionAsset['function_type'], points: number[][], values: Record<string, unknown>) => {
    setConflict(undefined);
    setEditingType(type);
    form.resetFields();
    form.setFieldsValue({
      function_type: type,
      interpolation: 'linear',
      status: 'draft',
      solve_strategy: type === 'piecewise_2d' ? 'triangulated_milp_exact' : 'segment_binary',
      x_name: 'x',
      y_name: type === 'piecewise_2d' ? 'y' : undefined,
      z_name: type === 'piecewise_2d' ? 'z' : 'y',
      points_json: pointText(points),
      ...values,
    });
    setManualPoints(pointRows(points));
    setEditing(true);
  };

  const startCreate = () => {
    setSelected(undefined);
    setValidation(undefined);
    setPreview(undefined);
    setPastePointsText('');
    setCommonFormValues('piecewise_1d', [], { function_id: generatedId('piecewise_1d'), name: '' });
  };

  const onEditTypeChange = (type: FunctionAsset['function_type']) => {
    setEditingType(type);
    form.setFieldsValue({
      function_type: type,
      function_id: selected ? selected.function_id : generatedId(type),
      solve_strategy: type === 'piecewise_2d' ? 'triangulated_milp_exact' : 'segment_binary',
      y_name: type === 'piecewise_2d' ? 'y' : undefined,
      z_name: type === 'piecewise_2d' ? 'z' : 'y',
    });
    if (!selected) {
      setManualPoints([]);
      form.setFieldValue('points_json', pointText([]));
    } else {
      const points = selected.function_type === 'piecewise_2d' ? selected.points_2d : selected.points;
      setManualPoints(pointRows(points));
      form.setFieldValue('points_json', pointText(points));
    }
  };

  const fillSamplePoints = () => {
    const points = editingType === 'piecewise_2d' ? samplePoints2d : samplePoints1d;
    setManualPoints(pointRows(points));
    form.setFieldValue('points_json', pointText(points));
  };

  const startEdit = (asset: FunctionAsset) => {
    setSelected(asset);
    setValidation(undefined);
    setPreview(undefined);
    setPastePointsText('');
    const type = asset.function_type || 'piecewise_1d';
    const points = type === 'piecewise_2d' ? (asset.points_2d || []) : (asset.points || []);
    const xMeta = asset.input_schema?.[0] || {};
    const yMeta = type === 'piecewise_2d' ? (asset.input_schema?.[1] || {}) : {};
    setCommonFormValues(type, points, {
      ...asset,
      x_name: xMeta.name || xMeta.code || 'x',
      x_unit: xMeta.unit || '',
      y_name: type === 'piecewise_2d' ? (yMeta.name || yMeta.code || 'y') : undefined,
      y_unit: type === 'piecewise_2d' ? (yMeta.unit || '') : undefined,
      z_name: asset.output_schema?.name || asset.output_schema?.code || (type === 'piecewise_2d' ? 'z' : 'y'),
      z_unit: asset.output_schema?.unit || '',
      points_json: pointText(points),
    });
  };

  const startImport = () => {
    setSelected(undefined);
    setValidation(undefined);
    setPreview(undefined);
    setImportType('piecewise_1d');
    setImportCsvText('');
    importForm.resetFields();
    importForm.setFieldsValue({
      function_id: generatedId('piecewise_1d'),
      name: '',
      function_type: 'piecewise_1d',
      csv_text: '',
      x_field: undefined,
      y_field: undefined,
      z_field: undefined,
      solve_strategy: 'segment_binary',
    });
    setImporting(true);
  };

  const applyCsvText = (text: string, type = importType) => {
    const parsed = parseCsvRows(text);
    const recommendations = text.trim() ? pickRecommendedFields(parsed.fields, type) : { x_field: undefined, y_field: undefined, z_field: undefined };
    setImportCsvText(text);
    importForm.setFieldsValue({ csv_text: text, ...recommendations });
  };

  const onImportTypeChange = (type: FunctionAsset['function_type']) => {
    setImportType(type);
    const parsed = parseCsvRows(importCsvText);
    const recommendations = importCsvText.trim() ? pickRecommendedFields(parsed.fields, type) : { x_field: undefined, y_field: undefined, z_field: undefined };
    importForm.setFieldsValue({
      function_type: type,
      function_id: generatedId(type),
      solve_strategy: type === 'piecewise_2d' ? 'triangulated_milp_exact' : 'segment_binary',
      ...recommendations,
    });
  };

  const fillCsvSample = (type: FunctionAsset['function_type']) => {
    setImportType(type);
    const text = type === 'piecewise_2d' ? sampleCsv2d : sampleCsv1d;
    importForm.setFieldsValue({
      function_type: type,
      function_id: generatedId(type),
      solve_strategy: type === 'piecewise_2d' ? 'triangulated_milp_exact' : 'segment_binary',
    });
    applyCsvText(text, type);
  };

  const editingStrategyOptions = strategyOptions(editingType, String(selected?.solve_strategy || ''));
  const importStrategyOptions = strategyOptions(importType);

  const surfaceDiagnostics = selected?.surface_diagnostics || selected?.diagnostics || {};
  const drawerTitle = editing ? (selected ? '编辑函数资产' : '新建函数资产') : importing ? '导入 CSV 函数资产' : selected?.name || '函数资产';
  const drawerRuntimeProps = import.meta.env.MODE === 'test'
    ? { destroyOnHidden: true, getContainer: false as const }
    : { destroyOnHidden: true };

  return (
    <>
      <PageHeader
        title="函数/曲线资产中心"
        description="管理组件化运筹模型可复用的分段线性曲线、二维曲面和求解策略。"
      />
      <MetricGrid columns={3}>
        <MetricCard title="资产总数" value={rows.length} description={`${oneDimCount} 条一维曲线 / ${twoDimCount} 个二维曲面`} tone="blue" />
        <MetricCard title="已被引用" value={usedCount} description="模型/组件绑定" tone="green" />
         <MetricCard title="异常资产" value={invalidCount} description={invalidCount ? '需要修正' : '暂无异常'} tone={invalidCount ? 'red' : 'neutral'} />
      </MetricGrid>

      <Card className="content-card section-gap" title="函数与曲线资产" extra={<div className="page-hero-actions section-heading-actions"><Button onClick={startImport}>导入 CSV</Button><Button type="primary" onClick={startCreate}>新建函数资产</Button></div>}>
        <Table<FunctionAsset>
          rowKey="function_id"
          loading={list.isLoading}
          dataSource={rows}
          pagination={false}
          columns={[
            { title: '名称', render: (_, row) => <Space orientation="vertical" size={0}><Typography.Text strong>{row.name || row.function_id}</Typography.Text><Typography.Text type="secondary">{row.function_id} · 修订 {row.revision || 1}</Typography.Text></Space> },
            { title: '类型', render: (_, row) => functionTypeText(row.function_type) },
            { title: '校验状态', render: (_, row) => <Tag color={validationColor(row.validation_status)}>{validationText(row.validation_status)}</Tag> },
            { title: '求解策略', render: (_, row) => solveStrategyText(row.solve_strategy) },
            { title: '状态', dataIndex: 'status', render: value => <StatusTag status={String(value || 'draft')} /> },
            { title: '引用模型版本数', render: (_, row) => <Tag>{new Set((row.referenced_by || []).filter(ref => ref.asset_type === 'model').map(ref => ref.model_id)).size}</Tag> },
            {
              title: '操作',
              fixed: 'right',
              width: 180,
              render: (_, row) => (
                <Space>
                  <Button type="link" onClick={() => { setSelected(row); setEditing(false); setValidation(undefined); setPreview(undefined); }}>查看</Button>
                  <Button type="link" onClick={() => startEdit(row)}>编辑</Button>
                  <Dropdown
                    trigger={['click']}
                    menu={{
                      items: [
                        { key: 'validate', label: '校验' },
                        { key: 'preview', label: '预览', disabled: row.validation_status === 'invalid' },
                      ],
                      onClick: ({ key }) => {
                        setSelected(row);
                        if (key === 'validate') validate.mutate(row);
                        if (key === 'preview') runPreview.mutate(row);
                      },
                    }}
                  >
                    <Button type="link" icon={<MoreOutlined />}>更多</Button>
                  </Dropdown>
                </Space>
              ),
            },
          ]}
        />
      </Card>

      <Drawer
        className="function-asset-drawer"
        size="large"
        open={editing || importing || !!selected || !!validation || !!preview}
        onClose={() => { setEditing(false); setImporting(false); setSelected(undefined); setValidation(undefined); setPreview(undefined); }}
        title={drawerTitle}
        footer={editing ? <Space className="function-asset-actions"><Button onClick={() => setEditing(false)}>取消</Button><Button type="primary" form="function-asset-edit" htmlType="submit" loading={save.isPending}>保存</Button></Space>
          : importing ? <Space className="function-asset-actions"><Button onClick={() => setImporting(false)}>取消</Button><Button type="primary" form="function-asset-import" htmlType="submit" loading={importCsv.isPending}>导入为草稿</Button></Space>
          : selected ? <Space className="function-asset-actions"><Button aria-label="编辑" onClick={() => startEdit(selected)}>编辑</Button><Button aria-label="校验" onClick={() => validate.mutate(selected)}>校验</Button><Button aria-label="预览" type="primary" disabled={selected.validation_status === 'invalid'} onClick={() => runPreview.mutate(selected)}>预览</Button></Space> : undefined}
        {...drawerRuntimeProps}
      >
        {editing ? (
          <Form id="function-asset-edit" className="function-asset-form" form={form} layout="vertical" onFinish={submitAsset}>
            {conflict && <Alert type="warning" showIcon title={`保存冲突：函数库已更新到 r${conflict.revision}`} description={<Space orientation="vertical" style={{ width: '100%' }}>
              <Typography.Text>当前编辑仍保留。比较下列内容后，可明确选择以最新修订为保存基线；随后点击保存才会创建新修订。</Typography.Text>
              <Collapse items={[{ key: 'function-conflict-diff', label: '比较本机编辑与最新修订', children: <pre>{JSON.stringify({
                本机编辑: { ...form.getFieldsValue(true), points: manualPoints.map(point => editingType === 'piecewise_2d' ? [point.x, point.y, point.z] : [point.x, point.y]) },
                最新修订: { revision: conflict.revision, input_schema: conflict.input_schema, output_schema: conflict.output_schema, solve_strategy: conflict.solve_strategy, points: conflict.points, points_2d: conflict.points_2d, out_of_domain_policy: conflict.out_of_domain_policy },
              }, null, 2)}</pre> }]} />
              <Button onClick={() => { setSelected(previous => previous ? { ...previous, revision: conflict.revision, content_hash: conflict.content_hash } : previous); setConflict(undefined); }}>保留当前编辑，采用最新保存基线</Button>
            </Space>} />}
            <Row gutter={12}>
              <Col span={24}>
                <Form.Item name="function_type" label="函数类型" rules={[{ required: true }]}>
                  <Select
                    disabled={!!selected}
                    options={[
                      { value: 'piecewise_1d', label: '一维曲线 y=f(x)' },
                      { value: 'piecewise_2d', label: '二维曲面 z=f(x,y)' },
                    ]}
                    onChange={onEditTypeChange}
                  />
                </Form.Item>
              </Col>
              <Col span={12}><Form.Item name="name" label="资产名称" rules={[{ required: true }]}><Input /></Form.Item></Col>
               <Col span={12}>
                 <Form.Item name="solve_strategy" label="求解策略" rules={[{ required: true }]}>
                   <Select options={editingStrategyOptions} />
                 </Form.Item>
               </Col>
               <Col span={24}>
                 <Form.Item noStyle shouldUpdate={(previous, current) => previous.solve_strategy !== current.solve_strategy}>
                   {({ getFieldValue }) => <StrategyHelp strategy={String(getFieldValue('solve_strategy') || '')} />}
                 </Form.Item>
               </Col>
              <Col span={24}><Typography.Text strong>输入字段</Typography.Text></Col>
              <Col span={12}><Form.Item name="x_name" label="x 名称" rules={[{ required: true }]}><Input /></Form.Item></Col>
              <Col span={12}><Form.Item name="x_unit" label="x 单位"><Input /></Form.Item></Col>
              {editingType === 'piecewise_2d' && <Col span={12}><Form.Item name="y_name" label="y 名称" rules={[{ required: true }]}><Input /></Form.Item></Col>}
              {editingType === 'piecewise_2d' && <Col span={12}><Form.Item name="y_unit" label="y 单位"><Input /></Form.Item></Col>}
              <Col span={24}><Typography.Text strong>输出字段</Typography.Text></Col>
              <Col span={12}><Form.Item name="z_name" label={editingType === 'piecewise_2d' ? 'z 名称' : '输出 y 名称'} rules={[{ required: true }]}><Input /></Form.Item></Col>
              <Col span={12}><Form.Item name="z_unit" label={editingType === 'piecewise_2d' ? 'z 单位' : '输出 y 单位'}><Input /></Form.Item></Col>
               <Col span={12}><Form.Item name="status" label="状态"><Select options={['draft', 'published', 'trial', 'active'].map(value => ({ value, label: functionStatusText(value) }))} /></Form.Item></Col>
              <Col span={24}><Form.Item name="description" label="说明"><Input /></Form.Item></Col>
            </Row>
            <Collapse
              className="function-asset-disclosure section-gap"
              ghost
              items={[{
                key: 'advanced',
                label: '高级配置',
                children: (
                  <>
                    <ContextNote collapsible
                      title="自定义技术标识"
                      description="函数 ID 是系统技术标识，默认自动生成；仅在需要外部 API、模型模板或组件绑定时手工修改。"
                    />
                    <Form.Item className="section-gap" name="function_id" label="函数 ID" rules={[{ required: true }]}><Input disabled={!!selected} /></Form.Item>
                  </>
                ),
              }]}
            />
            <Card
              className="section-gap"
              title={editingType === 'piecewise_2d' ? '二维曲面数据 points_2d' : '一维曲线数据 points'}
              extra={<Space><Button onClick={() => setManualPoints(points => [...points, { key: `point_${Date.now()}`, x: 0, y: 0, z: editingType === 'piecewise_2d' ? 0 : undefined }])}>添加点</Button><Button onClick={fillSamplePoints}>填充示例数据</Button><Button onClick={() => setManualPoints(points => [...points].sort((a, b) => Number(a.x) - Number(b.x)))}>按 x 排序</Button></Space>}
            >
              <ContextNote
                className="point-count-notice"
                title={editingType === 'piecewise_2d' ? '二维曲面至少需要 3 个点，规则网格建议至少 4 个点。' : '一维曲线至少需要 2 个点。'}
              />
              <Form.Item label="批量粘贴点">
                <Input.TextArea rows={3} value={pastePointsText} onChange={event => setPastePointsText(event.target.value)} placeholder={editingType === 'piecewise_2d' ? '0 0 1\n10 0 21\n0 10 31' : '0 0\n100 20\n200 45'} />
                <Button className="section-gap-tight" onClick={applyPastedPoints}>应用粘贴数据</Button>
              </Form.Item>
              <Table
                size="small"
                pagination={false}
                rowKey="key"
                locale={{ emptyText: '暂无点数据，请添加点或粘贴数据' }}
                dataSource={manualPoints}
                columns={[
                  { title: 'x', dataIndex: 'x', render: (_value, row, index) => <InputNumber value={row.x} onChange={value => setManualPoints(points => points.map((item, itemIndex) => itemIndex === index ? { ...item, x: Number(value) } : item))} /> },
                  { title: editingType === 'piecewise_2d' ? 'y' : '输出 y', dataIndex: 'y', render: (_value, row, index) => <InputNumber value={row.y} onChange={value => setManualPoints(points => points.map((item, itemIndex) => itemIndex === index ? { ...item, y: Number(value) } : item))} /> },
                  ...(editingType === 'piecewise_2d' ? [{ title: 'z', dataIndex: 'z', render: (_value: unknown, row: ManualPoint, index: number) => <InputNumber value={row.z} onChange={value => setManualPoints(points => points.map((item, itemIndex) => itemIndex === index ? { ...item, z: Number(value) } : item))} /> }] : []),
                  { title: '操作', width: 90, render: (_value, _row, index) => <Button danger type="link" onClick={() => setManualPoints(points => points.filter((_, itemIndex) => itemIndex !== index))}>删除</Button> },
                ]}
              />
            </Card>
            <Collapse ghost className="function-asset-disclosure section-gap" items={[{ key: 'debug', label: '高级 JSON 调试', children: <Form.Item className="function-json-field" name="points_json"><Input.TextArea aria-label="点 JSON" rows={8} onBlur={event => setManualPoints(parsePointText(event.target.value))} /></Form.Item> }]} />
          </Form>
        ) : importing ? (
          <Form id="function-asset-import" className="function-asset-form" form={importForm} layout="vertical" onFinish={submitCsv}>
            <Row gutter={12}>
              <Col span={12}><Form.Item name="name" label="资产名称" rules={[{ required: true }]}><Input /></Form.Item></Col>
              <Col span={12}><Form.Item name="function_type" label="函数类型" rules={[{ required: true }]}><Select options={[{ value: 'piecewise_1d', label: '一维曲线 y=f(x)' }, { value: 'piecewise_2d', label: '二维曲面 z=f(x,y)' }]} onChange={onImportTypeChange} /></Form.Item></Col>
               <Col span={12}>
                 <Form.Item name="solve_strategy" label="求解策略"><Select options={importStrategyOptions} /></Form.Item>
               </Col>
               <Col span={24}>
                 <Form.Item noStyle shouldUpdate={(previous, current) => previous.solve_strategy !== current.solve_strategy}>
                   {({ getFieldValue }) => <StrategyHelp strategy={String(getFieldValue('solve_strategy') || '')} />}
                 </Form.Item>
               </Col>
              <Col span={importType === 'piecewise_2d' ? 8 : 12}><Form.Item name="x_field" label="x 字段" rules={[{ required: true }]}><Select allowClear showSearch options={importPreview.fields.map(field => ({ value: field, label: field }))} /></Form.Item></Col>
              <Col span={importType === 'piecewise_2d' ? 8 : 12}><Form.Item name="y_field" label="y 字段" rules={[{ required: true }]}><Select allowClear showSearch options={importPreview.fields.map(field => ({ value: field, label: field }))} /></Form.Item></Col>
              {importType === 'piecewise_2d' && <Col span={8}><Form.Item name="z_field" label="z 字段" rules={[{ required: true }]}><Select allowClear showSearch options={importPreview.fields.map(field => ({ value: field, label: field }))} /></Form.Item></Col>}
              <Col span={8}><Form.Item name="x_unit" label="x 单位"><Input /></Form.Item></Col>
              <Col span={8}><Form.Item name="y_unit" label="y 单位"><Input /></Form.Item></Col>
              {importType === 'piecewise_2d' && <Col span={8}><Form.Item name="z_unit" label="z 单位"><Input /></Form.Item></Col>}
            </Row>
            <Collapse
              className="function-asset-disclosure section-gap"
              ghost
              items={[{
                key: 'advanced',
                label: '高级配置',
                children: (
                  <>
                    <ContextNote collapsible
                      title="自定义技术标识"
                      description="函数 ID 是系统技术标识，默认自动生成；仅在需要外部 API、模型模板或组件绑定时手工修改。"
                    />
                    <Form.Item className="section-gap" name="function_id" label="函数 ID" rules={[{ required: true }]}><Input /></Form.Item>
                  </>
                ),
              }]}
            />
            <Space className="section-gap" wrap>
              <Upload
                accept=".csv,text/csv"
                maxCount={1}
                beforeUpload={file => {
                  const reader = new FileReader();
                  reader.onload = event => applyCsvText(String(event.target?.result || ''));
                  reader.readAsText(file);
                  return false;
                }}
              >
                <Button>选择 CSV 文件</Button>
              </Upload>
              <Button onClick={() => fillCsvSample('piecewise_1d')}>填充一维示例</Button>
              <Button onClick={() => fillCsvSample('piecewise_2d')}>填充二维示例</Button>
            </Space>
            <Form.Item className="section-gap" name="csv_text" label="CSV 内容" rules={[{ required: true, message: '请上传 CSV 文件或粘贴 CSV 内容' }]}>
              <Input.TextArea rows={6} placeholder="请上传 CSV 文件或粘贴 CSV 内容" onChange={event => applyCsvText(event.target.value)} />
            </Form.Item>
            <Card size="small" title="字段识别">
              {!importCsvText.trim() ? (
                <ContextNote title="请上传 CSV 文件或粘贴 CSV 内容" />
              ) : (
                <>
                  <Descriptions size="small" column={3} items={[
                    { key: 'fields', label: '字段列表', children: importPreview.fields.join(', ') || '-' },
                    { key: 'x', label: 'x 字段', children: importForm.getFieldValue('x_field') || '-' },
                    { key: 'y', label: 'y 字段', children: importForm.getFieldValue('y_field') || '-' },
                    { key: 'z', label: 'z 字段', children: importType === 'piecewise_2d' ? (importForm.getFieldValue('z_field') || '-') : '不适用' },
                  ]} />
                  <Collapse
                    className="section-gap"
                    items={[{
                      key: 'preview',
                      label: `高级预览：前 ${importPreview.rows.length} 行`,
                      children: <Table className="import-preview-table" size="small" pagination={false} rowKey={row => JSON.stringify(row)} dataSource={importPreview.rows} columns={importPreview.fields.map(field => ({ title: field, dataIndex: field }))} />,
                    }]}
                  />
                </>
              )}
            </Card>
          </Form>
        ) : selected ? (
          <Space orientation="vertical" size={16} style={{ width: '100%' }}>
            <Descriptions className="function-asset-summary" bordered size="small" column={{ xs: 1, sm: 1, md: 2 }}>
              <Descriptions.Item label="函数 ID" span="filled">{selected.function_id}</Descriptions.Item>
              <Descriptions.Item label="业务展示名" span="filled">{selected.name || selected.function_id}</Descriptions.Item>
              <Descriptions.Item label="类型">{functionTypeText(selected.function_type)}</Descriptions.Item>
              <Descriptions.Item label="校验状态"><Tag color={validationColor(selected.validation_status)}>{validationText(selected.validation_status)}</Tag></Descriptions.Item>
              <Descriptions.Item label="求解策略">{solveStrategyText(selected.solve_strategy)}</Descriptions.Item>
              <Descriptions.Item label={<span title="模型版本与任务的引用记录数">引用记录数</span>}>{(selected.referenced_by || []).length}</Descriptions.Item>
              <Descriptions.Item label="错误 / 警告">{(selected.validation_errors || []).length} / {(selected.validation_warnings || []).length}</Descriptions.Item>
            </Descriptions>

            {selected.function_type === 'piecewise_2d' ? (
              <Card size="small" title="二维曲面诊断" className="function-surface-diagnostics">
                <Descriptions size="small" column={3} items={[
                  { key: 'x_dim', label: 'x 维度', children: `${schemaName(selected, 'input', 0)} / q_gen` },
                  { key: 'y_dim', label: 'y 维度', children: `${schemaName(selected, 'input', 1)} / head` },
                  { key: 'z_dim', label: 'z 输出', children: `${schemaName(selected, 'output')} / power` },
                  { key: 'points', label: '点数量', children: String(selected.domain?.point_count ?? selected.points_2d?.length ?? '-') },
                  { key: 'triangles', label: '三角形数量', children: String(surfaceDiagnostics.triangle_count ?? selected.triangles?.length ?? '-') },
                  { key: 'x', label: 'x 定义域', children: `${selected.domain?.x_min ?? '-'} .. ${selected.domain?.x_max ?? '-'}` },
                  { key: 'y', label: 'y 定义域', children: `${selected.domain?.y_min ?? '-'} .. ${selected.domain?.y_max ?? '-'}` },
                  { key: 'z', label: 'z 值域', children: `${selected.domain?.z_min ?? '-'} .. ${selected.domain?.z_max ?? '-'}` },
                  { key: 'grid', label: '是否规则网格', children: boolText(surfaceDiagnostics.is_regular_grid ?? '-') },
                  { key: 'triangulable', label: '是否可三角剖分', children: boolText(surfaceDiagnostics.triangulable ?? selected.triangulation_status !== 'failed') },
                  { key: 'duplicates', label: '是否存在重复点', children: boolText(Number(surfaceDiagnostics.duplicate_point_count ?? 0) > 0) },
                  { key: 'status', label: '三角化状态', children: triangulationStatusText(selected.triangulation_status || surfaceDiagnostics.triangulation_status || '-') },
                  { key: 'degenerate', label: '退化三角形数量', children: String(surfaceDiagnostics.degenerate_triangle_count ?? 0) },
                  { key: 'recommended', label: '推荐求解策略', children: solveStrategyText(String(surfaceDiagnostics.recommended_solve_strategy || selected.solve_strategy || '')) },
                ]} />
                <div className="function-surface-impact">
                  <Typography.Text type="secondary">预计 MILP 二进制变量影响</Typography.Text>
                  <span>每个曲面命中点约增加 {Math.max(1, Number(surfaceDiagnostics.triangle_count ?? selected.triangles?.length ?? 1))} 个三角选择变量，规模会随时段数和电站数放大。</span>
                </div>
              </Card>
            ) : (
              <Card size="small" title="曲线诊断">
                <Descriptions size="small" column={3} items={[
                  { key: 'count', label: '断点数量', children: selected.domain?.breakpoint_count ?? selected.points?.length ?? '-' },
                  { key: 'domain', label: '定义域', children: `${selected.domain?.x_min ?? '-'} .. ${selected.domain?.x_max ?? '-'}` },
                  { key: 'range', label: '值域', children: `${selected.domain?.y_min ?? '-'} .. ${selected.domain?.y_max ?? '-'}` },
                  { key: 'monotonicity', label: '单调性', children: String(selected.monotonicity || '-') },
                  { key: 'convexity', label: '凸性', children: String(selected.convexity || selected.diagnostics?.convexity || '-') },
                ]} />
              </Card>
            )}
            {(selected.validation_errors || []).length > 0 && <Alert type="error" title="校验错误" description={validationList(selected.validation_errors)} />}
            {(selected.validation_warnings || []).length > 0 && <Alert type="warning" title="校验警告" description={validationList(selected.validation_warnings)} />}
            {validation && <Alert type={validation.valid ? 'success' : 'error'} showIcon title={validation.valid ? '校验通过' : '校验失败'} description={validation.valid ? '函数资产可用于模型绑定。' : validationList(validation.errors)} />}

            {selected.validation_status !== 'invalid' && selected.function_type === 'piecewise_2d' && (
              <Card
                size="small"
                title="二维曲面预览"
                extra={<Segmented size="small" value={surfaceChartMode} onChange={value => setSurfaceChartMode(value as SurfaceChartMode)} options={[{ label: '着色曲面', value: 'surface' }, { label: '三角网格', value: 'mesh' }]} />}
                className="surface-preview-card"
              >
                <ContextNote
                  collapsible
                  title="如何理解二维插值结果？"
                  description="输入 x/y 后返回插值 z、命中的三角形 triangle 和插值权重 lambda。triangle 表示当前点所在的三角面片，lambda 表示该点在三个顶点上的插值权重；后端未返回时显示“当前未返回该项”。"
                />
                <LazyEChart option={surfaceChartOption(selected, preview, previewInput, surfaceChartMode)} style={{ height: 340 }} />
                <Space className="surface-preview-toolbar" wrap>
                  <InputNumber value={previewInput.x} onChange={value => setPreviewInput(current => ({ ...current, x: Number(value) }))} addonBefore="x" />
                  <InputNumber value={previewInput.y} onChange={value => setPreviewInput(current => ({ ...current, y: Number(value) }))} addonBefore="y" />
                  <Button onClick={() => runPreview.mutate(selected)}>计算 z</Button>
                </Space>
                {preview && preview.status && (
                  <Descriptions className="section-gap" size="small" column={4} items={[
                    { key: 'status', label: '状态', children: preview.status },
                    { key: 'z', label: '插值 z', children: preview.z ?? '当前未返回该项' },
                    { key: 'triangle', label: 'triangle', children: preview.triangle ? JSON.stringify(preview.triangle) : '当前未返回该项' },
                    { key: 'lambda', label: 'lambda', children: preview.lambda ? JSON.stringify(preview.lambda) : '当前未返回该项' },
                  ]} />
                )}
              </Card>
            )}
            {selected.validation_status !== 'invalid' && selected.function_type !== 'piecewise_2d' && (selected.points || []).length > 0 && (
              <Card
                size="small"
                title="一维曲线预览"
                extra={<Segmented size="small" value={curveChartMode} onChange={value => setCurveChartMode(value as CurveChartMode)} options={[{ label: '曲线视图', value: 'curve' }, { label: '分段结构', value: 'segments' }]} />}
                className="curve-preview-card"
              >
                <LazyEChart option={curveChartOption(selected, preview, curveChartMode)} style={{ height: 320 }} />
                <div className="curve-preview-meta">
                  <span><b>{(selected.points || []).length}</b> 个断点</span>
                  <span><b>{Math.max(0, (selected.points || []).length - 1)}</b> 个线性分段</span>
                  <span>定义域 <b>{String(selected.domain?.x_min ?? '-')} – {String(selected.domain?.x_max ?? '-')}</b></span>
                  <span>值域 <b>{String(selected.domain?.y_min ?? '-')} – {String(selected.domain?.y_max ?? '-')}</b></span>
                </div>
              </Card>
            )}
            {selected.validation_status !== 'invalid' && preview?.values && <Table rowKey="x" size="small" pagination={false} dataSource={preview.values} columns={previewColumns} />}

            {(selected.referenced_by || []).length > 0 && (
              <Table
                className="function-reference-table"
                size="small"
                pagination={false}
                rowKey={row => `${row.asset_type}-${row.model_id}-${row.task_id || ''}-${row.function_revision}`}
                dataSource={selected.referenced_by || []}
                columns={[
                  { title: '模型', dataIndex: 'model_name', width: 220, ellipsis: true },
                  { title: '模型 ID', dataIndex: 'model_id', width: 300, ellipsis: true },
                  { title: '模型版本', dataIndex: 'model_version', width: 140, ellipsis: true },
                  { title: '使用函数修订', dataIndex: 'function_revision', width: 130 },
                  { title: '状态', width: 220, ellipsis: true, render: (_, row) => row.asset_type === 'task' ? `任务 ${row.task_id}` : row.is_active_version ? '当前正式版本' : row.model_status || '历史记录' },
                  { title: '组件使用次数', dataIndex: 'component_use_count', width: 130 },
                  { title: '引用时间', dataIndex: 'referenced_at', width: 180 },
                ]}
                scroll={{ x: 1320 }}
              />
            )}
            <Collapse ghost className="function-asset-disclosure" items={[{ key: 'debug', label: '高级调试', children: <pre className="function-debug-json">{JSON.stringify({ points: selected.points, points_2d: selected.points_2d, triangles: selected.triangles, validation, diagnostics: selected.diagnostics, surface_diagnostics: selected.surface_diagnostics }, null, 2)}</pre> }]} />
          </Space>
        ) : null}
      </Drawer>
    </>
  );
}
