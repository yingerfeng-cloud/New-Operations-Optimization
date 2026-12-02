import { Alert, Button, Card, Collapse, Drawer, Empty, Form, Input, InputNumber, Popconfirm, Select, Space, Switch, Tabs, Tag, Typography } from 'antd';
import { ResizableTable as Table } from '../../../components/ResizableTable';
import type { ColumnsType } from 'antd/es/table';
import { useState } from 'react';
import type { ModelDraft } from '../stores/modelCreationStore';
import { SemanticOverviewCard } from '../components/SemanticOverviewCard';
import { ComponentDependencyCard, type BindingTarget } from '../components/ComponentDependencyCard';
import { ComponentPickerDrawer } from '../components/ComponentPickerDrawer';
import { ParameterBindingDrawer } from '../components/ParameterBindingDrawer';
import { TimeDimensionConfigCard } from '../components/TimeDimensionConfigCard';
import { MccormickConfig } from '../components/MccormickConfig';
import { reconcileComponentParameterBindings } from '../utils/componentParameterBindings';

type SemanticKind = 'sets' | 'parameters' | 'variables';
type SetRow = ModelDraft['semantic']['sets'][number];
type ParameterRow = ModelDraft['semantic']['parameters'][number];
type VariableRow = ModelDraft['semantic']['variables'][number];
type SemanticRow = SetRow | ParameterRow | VariableRow;

const sourceOptions = [
  { label: '运行时注入', value: 'runtime' },
  { label: '静态参数', value: 'static' },
  { label: '业务台账', value: 'ledger' },
  { label: '系统生成', value: 'system' },
];

export function mergeSelectedComponentParameters(
  current: ModelDraft['semantic']['parameters'],
  components: ModelDraft['components'],
): ModelDraft['semantic']['parameters'] {
  const merged = current.map(parameter => ({ ...parameter }));
  const known = new Set(merged.map(parameter => parameter.code));
  components.forEach(component => {
    const definition = component.definition && typeof component.definition === 'object' && !Array.isArray(component.definition)
      ? component.definition as Record<string, unknown>
      : {};
    const rawParameters = Array.isArray(component.parameters)
      ? component.parameters
      : Array.isArray(definition.parameters)
        ? definition.parameters
        : [];
    rawParameters.forEach(raw => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
      const parameter = raw as Record<string, unknown>;
      const code = String(parameter.code || parameter.key || parameter.name || '').trim();
      if (!code || known.has(code)) return;
      const source = String(parameter.sourceType || parameter.source_type || parameter.source_system || 'runtime');
      const sourceType = ['static', 'ledger', 'system'].includes(source) ? source : 'runtime';
      merged.push({
        ...parameter,
        code,
        name: String(parameter.name || code),
        sourceType,
        source_type: sourceType,
        required: parameter.required !== false,
      } as ModelDraft['semantic']['parameters'][number]);
      known.add(code);
    });
  });
  return merged;
}

const variableTypeOptions = [
  { label: '连续变量', value: 'continuous' },
  { label: '0-1 变量', value: 'binary' },
  { label: '整数变量', value: 'integer' },
];

const variableDomainMap = {
  continuous: 'NonNegativeReals',
  binary: 'Binary',
  integer: 'Integers',
} as const;

function parseList(value?: string | string[]) {
  if (Array.isArray(value)) return value;
  return String(value || '').split(',').map(item => item.trim()).filter(Boolean);
}

function formatList(value?: string[]) {
  return (value || []).join(', ');
}

function valueText(value: unknown) {
  return value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function parseValue(value: unknown) {
  const text = String(value ?? '').trim();
  if (!text) return undefined;
  try { return JSON.parse(text); } catch { return text; }
}

function duplicateCodes(rows: Array<{ code?: unknown }>) {
  const seen = new Set<string>();
  const duplicated = new Set<string>();
  rows.forEach(row => {
    // Historical/backend templates can contain partially populated semantic rows.
    // Keep the semantic step accessible and let the editor surface that row.
    const code = typeof row.code === 'string' ? row.code.trim() : '';
    if (!code) return;
    if (seen.has(code)) duplicated.add(code);
    seen.add(code);
  });
  return duplicated;
}

function getComponentRows(component: Record<string, unknown>, key: string) {
  const value = component[key];
  return Array.isArray(value) ? value as Array<Record<string, unknown>> : [];
}

const tableRowIds = new WeakMap<object, string>();
let tableRowSeq = 0;

function stableRowKey(row: { code?: string; name?: string }) {
  if (!tableRowIds.has(row)) {
    tableRowIds.set(row, `${String(row.code || row.name || 'row')}-${tableRowSeq}`);
    tableRowSeq += 1;
  }
  return tableRowIds.get(row)!;
}

export function Step2SemanticModel({ draft, onChange }: { draft: ModelDraft; onChange: (d: ModelDraft) => void }) {
  const [editing, setEditing] = useState<{ kind: SemanticKind; index?: number; row: SemanticRow }>();
  const [bindingTarget, setBindingTarget] = useState<BindingTarget>();
  const [componentPickerOpen, setComponentPickerOpen] = useState(false);
  const [form] = Form.useForm<Record<string, unknown>>();

  const setRows = <K extends SemanticKind>(kind: K, rows: ModelDraft['semantic'][K]) => {
    onChange({ ...draft, semantic: { ...draft.semantic, [kind]: rows } });
  };

  const openEdit = (kind: SemanticKind, row?: SemanticRow, index?: number) => {
    const defaults = {
      sets: { code: `set_${draft.semantic.sets.length + 1}`, name: `业务集合 ${draft.semantic.sets.length + 1}`, sourceType: 'runtime', defaultSize: 1 },
      parameters: { code: `param_${draft.semantic.parameters.length + 1}`, name: `业务参数 ${draft.semantic.parameters.length + 1}`, sourceType: 'runtime', required: true },
      variables: { code: `var_${draft.semantic.variables.length + 1}`, name: `决策变量 ${draft.semantic.variables.length + 1}`, variableType: 'continuous', lowerBound: 0, domain: variableDomainMap.continuous },
    } as const;
    const next = row || defaults[kind];
    setEditing({ kind, index, row: next });
    form.resetFields();
    form.setFieldsValue({
      ...next,
      membersText: kind === 'sets' ? JSON.stringify((next as SetRow).values || (next as SetRow & { members?: unknown[] }).members || []) : undefined,
      dimensionText: formatList(('indices' in next ? next.indices : undefined) || ('dimension' in next ? next.dimension : undefined)),
      defaultText: valueText((next as ParameterRow).defaultValue ?? (next as ParameterRow).default_value ?? (next as ParameterRow).default),
      exampleText: valueText((next as ParameterRow).exampleValue),
    });
  };

  const removeRow = (kind: SemanticKind, index: number) => {
    setRows(kind, draft.semantic[kind].filter((_, rowIndex) => rowIndex !== index) as never);
  };

  const saveBinding = (target: BindingTarget, binding: Record<string, unknown>) => {
    const components = draft.components.map((component, index) => {
      if (index !== target.componentIndex) return component;
      const currentBindings = Array.isArray(component.parameter_bindings) ? component.parameter_bindings as Array<Record<string, unknown>> : [];
      const targetCode = String(target.parameterCode || binding.component_parameter || binding.parameter || binding.code || '');
      const existingIndex = currentBindings.findIndex(row => String(row.component_parameter || row.parameter || row.parameter_code || row.code || '') === targetCode);
      const nextBindings = [...currentBindings];
      if (existingIndex >= 0) nextBindings[existingIndex] = binding;
      else nextBindings.push(binding);
      return { ...component, parameter_bindings: nextBindings };
    });
    onChange({ ...draft, components });
  };

  const saveEditing = async () => {
    if (!editing) return;
    let values: Record<string, unknown>;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    let row: SemanticRow;
    if (editing.kind === 'sets') {
      const members = JSON.parse(String(values.membersText || '[]')) as unknown[];
      row = {
        ...editing.row,
        code: String(values.code || ''),
        name: String(values.name || ''),
        description: String(values.description || ''),
        dimensionType: String(values.dimensionType || 'business'),
        sourceType: values.sourceType as SetRow['sourceType'],
        source_type: values.sourceType as SetRow['source_type'],
        defaultSize: members.length,
        values: members,
        ...('members' in editing.row ? { members: members } : {}),
      };
    } else if (editing.kind === 'parameters') {
      const dimension = parseList(values.dimensionText as string);
      row = {
        ...editing.row,
        code: String(values.code || ''),
        name: String(values.name || ''),
        unit: String(values.unit || ''),
        indices: dimension,
        dimension,
        sourceType: values.sourceType as ParameterRow['sourceType'],
        source_type: values.sourceType as ParameterRow['source_type'],
        required: Boolean(values.required),
        defaultValue: parseValue(values.defaultText),
        default: parseValue(values.defaultText),
        default_value: parseValue(values.defaultText),
        exampleValue: parseValue(values.exampleText),
        sample_value: parseValue(values.exampleText),
        description: String(values.description || ''),
      };
    } else {
      const dimension = parseList(values.dimensionText as string);
      const variableType = (values.variableType || 'continuous') as keyof typeof variableDomainMap;
      row = {
        ...editing.row,
        code: String(values.code || ''),
        name: String(values.name || ''),
        variableType: variableType as VariableRow['variableType'],
        indices: dimension,
        dimension,
        lowerBound: values.lowerBound as string | number,
        upperBound: values.upperBound as string | number,
        unit: String(values.unit || ''),
        description: String(values.description || ''),
        domain: variableDomainMap[variableType],
      };
    }
    const rows = [...draft.semantic[editing.kind]] as SemanticRow[];
    if (editing.index === undefined) rows.push(row);
    else rows[editing.index] = row;
    setRows(editing.kind, rows as never);
    setEditing(undefined);
  };

  const setDuplicates = duplicateCodes(draft.semantic.sets);
  const parameterDuplicates = duplicateCodes(draft.semantic.parameters);
  const variableDuplicates = duplicateCodes(draft.semantic.variables);
  const duplicateMessages = [
    setDuplicates.size ? `集合编码重复：${Array.from(setDuplicates).join(', ')}` : '',
    parameterDuplicates.size ? `参数编码重复：${Array.from(parameterDuplicates).join(', ')}` : '',
    variableDuplicates.size ? `变量编码重复：${Array.from(variableDuplicates).join(', ')}` : '',
  ].filter(Boolean);

  const actionColumn = (kind: SemanticKind): ColumnsType<SemanticRow>[number] => ({
    title: '操作',
    fixed: 'right',
    width: 140,
    render: (_value, row, index) => (
      'managed_by' in row && row.managed_by === 'time_dimension' ? <Tag color="blue">系统托管</Tag> :
      <Space>
        <Button type="link" onClick={() => openEdit(kind, row, index)}>编辑</Button>
        <Popconfirm title="确认删除？" onConfirm={() => removeRow(kind, index)}>
          <Button danger type="link">删除</Button>
        </Popconfirm>
      </Space>
    ),
  });

  const setColumns: ColumnsType<SetRow> = [
    { title: '编码', dataIndex: 'code', render: value => <Typography.Text type={setDuplicates.has(value) ? 'danger' : undefined}>{value}</Typography.Text> },
    { title: '名称', dataIndex: 'name' },
    { title: '结构类型', dataIndex: 'dimensionType', render: value => value || '-' },
    { title: '来源', render: (_, row) => row.sourceType || row.source_type || 'runtime' },
    { title: '成员', render: (_, row) => JSON.stringify(row.values || []) },
    { title: '说明', dataIndex: 'description', render: value => value || '-' },
    actionColumn('sets') as ColumnsType<SetRow>[number],
  ];
  const parameterColumns: ColumnsType<ParameterRow> = [
    { title: '编码', dataIndex: 'code', render: value => <Typography.Text type={parameterDuplicates.has(value) ? 'danger' : undefined}>{value}</Typography.Text> },
    { title: '名称', dataIndex: 'name' },
    { title: '维度', render: (_, row) => formatList(row.indices || row.dimension) || '标量' },
    { title: '单位', dataIndex: 'unit', render: value => value || '-' },
    { title: '必填', dataIndex: 'required', render: value => value ? <Tag color="red">必填</Tag> : <Tag>可选</Tag> },
    { title: '默认值', render: (_, row) => String(row.defaultValue ?? row.default_value ?? row.default ?? '-') },
    { title: '示例值', dataIndex: 'exampleValue', render: value => String(value ?? '-') },
    actionColumn('parameters') as ColumnsType<ParameterRow>[number],
  ];
  const variableColumns: ColumnsType<VariableRow> = [
    { title: '编码', dataIndex: 'code', render: value => <Typography.Text type={variableDuplicates.has(value) ? 'danger' : undefined}>{value}</Typography.Text> },
    { title: '名称', dataIndex: 'name' },
    { title: '类型', dataIndex: 'variableType', render: value => variableTypeOptions.find(item => item.value === value)?.label || '连续变量' },
    { title: '维度/索引', render: (_, row) => formatList(row.indices || row.dimension) || '标量' },
    { title: '下界', dataIndex: 'lowerBound', render: value => value ?? '-' },
    { title: '上界', dataIndex: 'upperBound', render: value => value ?? '-' },
    { title: '单位', dataIndex: 'unit', render: value => value || '-' },
    actionColumn('variables') as ColumnsType<VariableRow>[number],
  ];

  const renderComponentPanel = () => {
    if (draft.basic_info.builder_mode !== 'component_based') return null;
    return (
      <Collapse
        className="section-gap"
        items={[{
          key: 'component-preview',
          label: '组件生成内容预览',
          children: (
            <Card>
              {draft.components.length ? (
                <Space orientation="vertical" size={16} style={{ width: '100%' }}>
                  {draft.components.map((component, componentIndex) => {
                    const name = String(component.display_name || component.name || component.code || component.component_id || `${String(component.component_id || 'component')}-${componentIndex}`);
                    const dependencies = [...new Set([...(Array.isArray(component.dependencies) ? component.dependencies as string[] : []), ...(Array.isArray(component.depends_on) ? component.depends_on as string[] : [])])];
                    return (
                      <Card key={`${name}-${componentIndex}`} size="small" title={name}>
                        <Tabs
                          size="small"
                          items={[
                            { key: 'required_sets', label: '必需集合', children: <Table size="small" pagination={false} rowKey={stableRowKey} dataSource={getComponentRows(component, 'required_sets')} columns={[{ title: '编码', dataIndex: 'code' }, { title: '名称', dataIndex: 'name' }, { title: '维度', dataIndex: 'dimension', render: value => formatList(value) }]} /> },
                            { key: 'parameters', label: '组件参数', children: <Table size="small" pagination={false} rowKey={stableRowKey} dataSource={getComponentRows(component, 'parameters')} columns={[{ title: '编码', dataIndex: 'code' }, { title: '名称', dataIndex: 'name' }, { title: '单位', dataIndex: 'unit' }, { title: '来源', dataIndex: 'source_system' }]} /> },
                            { key: 'variables', label: '生成变量', children: <Table size="small" pagination={false} rowKey={stableRowKey} dataSource={getComponentRows(component, 'variables')} columns={[{ title: '编码', dataIndex: 'code' }, { title: '名称', dataIndex: 'name' }, { title: '维度', dataIndex: 'dimension', render: value => formatList(value) }]} /> },
                            { key: 'dependencies', label: '上游组件依赖', children: dependencies.length ? <Space wrap>{dependencies.map((item, depIndex) => <Tag key={`${item}-${depIndex}`}>{item}</Tag>)}</Space> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="无上游组件依赖" /> },
                          ]}
                        />
                      </Card>
                    );
                  })}
                </Space>
              ) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚未选择组件" />}
            </Card>
          ),
        }]}
      />
    );
  };

  return (
    <>
      {duplicateMessages.length > 0 && <Alert className="section-gap compact-step-note" type="error" showIcon title="编码唯一性校验失败" description={duplicateMessages.join('；')} />}
      {draft.basic_info.builder_mode === 'component_based' && draft.components.map((component, index) => String(component.type || component.component_id) === 'mccormick_bilinear_relaxation_component' ? <MccormickConfig key={index} draft={draft} index={index} onChange={onChange} /> : null)}
      <div className="semantic-workbench section-gap">
        <SemanticOverviewCard
          draft={draft}
          onAddSet={() => openEdit('sets')}
          onAddParameter={() => openEdit('parameters')}
          onAddVariable={() => openEdit('variables')}
          onEditSet={index => openEdit('sets', draft.semantic.sets[index], index)}
          onEditParameter={index => openEdit('parameters', draft.semantic.parameters[index], index)}
          onEditVariable={index => openEdit('variables', draft.semantic.variables[index], index)}
        />
        <div data-section-key="dependencies">
          <ComponentDependencyCard
            draft={draft}
            onEditBinding={setBindingTarget}
            onSelectComponents={draft.basic_info.builder_mode === 'component_based' ? () => setComponentPickerOpen(true) : undefined}
            onRemoveComponent={draft.basic_info.builder_mode === 'component_based'
              ? (index, dependentIndices) => {
                const removed = new Set([index, ...dependentIndices]);
                onChange({ ...draft, components: draft.components.filter((_, componentIndex) => !removed.has(componentIndex)) });
              }
              : undefined}
          />
        </div>
      </div>
      <div data-section-key="time"><TimeDimensionConfigCard draft={draft} onChange={onChange} /></div>
      <Collapse
        className="section-gap"
        items={[{
          key: 'advanced-detail',
          label: '高级明细',
          children: (
            <Tabs
              items={[
                { key: 'sets', label: `集合 ${draft.semantic.sets.length}`, children: <Card extra={<Button data-testid="add-set" onClick={() => openEdit('sets')}>新增集合</Button>}><Table className="semantic-detail-table" size="small" pagination={false} rowKey={stableRowKey} dataSource={draft.semantic.sets} columns={setColumns} /></Card> },
                { key: 'parameters', label: `参数 ${draft.semantic.parameters.length}`, children: <Card extra={<Button data-testid="add-parameter" onClick={() => openEdit('parameters')}>新增参数</Button>}><Table className="semantic-detail-table" size="small" pagination={false} rowKey={stableRowKey} dataSource={draft.semantic.parameters} columns={parameterColumns} /></Card> },
                { key: 'variables', label: `变量 ${draft.semantic.variables.length}`, children: <Card extra={<Button data-testid="add-variable" onClick={() => openEdit('variables')}>新增变量</Button>}><Table className="semantic-detail-table" size="small" pagination={false} rowKey={stableRowKey} dataSource={draft.semantic.variables} columns={variableColumns} /></Card> },
                { key: 'rules', label: '业务规则', children: <Card><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="业务规则用于描述边界、守恒、启停等约束口径，后续可转换为组件或公式。" /></Card> },
              ]}
            />
          ),
        }]}
      />
      {renderComponentPanel()}
      {componentPickerOpen && (
        <ComponentPickerDrawer
          open
          selectedComponents={draft.components}
          onClose={() => setComponentPickerOpen(false)}
          onConfirm={components => {
            const parameters = mergeSelectedComponentParameters(draft.semantic.parameters, components);
            onChange({
              ...draft,
              components: reconcileComponentParameterBindings(parameters, components),
              semantic: {
                ...draft.semantic,
                parameters,
              },
            });
            setComponentPickerOpen(false);
          }}
        />
      )}
      <ParameterBindingDrawer
        draft={draft}
        target={bindingTarget}
        open={!!bindingTarget}
        onClose={() => setBindingTarget(undefined)}
        onSave={saveBinding}
      />
      <Drawer
        size="large"
        title={editing ? `${editing.index === undefined ? '新增' : '编辑'}${editing.kind === 'sets' ? '集合' : editing.kind === 'parameters' ? '参数' : '变量'}` : ''}
        open={!!editing}
        onClose={() => setEditing(undefined)}
        footer={<Space style={{ width: '100%', justifyContent: 'flex-end' }}><Button onClick={() => setEditing(undefined)}>取消</Button><Button type="primary" onClick={saveEditing}>保存</Button></Space>}
      >
        <Form form={form} layout="vertical">
          <Form.Item name="code" label="编码" rules={[{ required: true, whitespace: true, message: '请输入编码' }]}><Input /></Form.Item>
          <Form.Item name="name" label="名称" rules={[{ required: true, whitespace: true, message: '请输入便于业务理解的名称' }]} extra="名称用于界面、校验提示和结果解释；编码用于公式与求解。"><Input /></Form.Item>
          {editing?.kind === 'sets' && (
            <>
              <Form.Item name="dimensionType" label="结构类型"><Input placeholder="time / business" /></Form.Item>
              <Form.Item name="sourceType" label="来源"><Select options={sourceOptions} /></Form.Item>
              <Form.Item name="defaultSize" label="默认规模"><InputNumber min={0} style={{ width: '100%' }} /></Form.Item>
              <Form.Item name="membersText" label="集合成员（JSON 数组）" extra={'按公式索引顺序填写实际成员，例如 ["U1","U2"] 或 [0,1]。默认规模不能替代成员；运行时来源也需提供用于测试的代表成员。'} rules={[{ validator: async (_, value) => {
                let members: unknown;
                try { members = JSON.parse(String(value || '[]')); } catch { throw new Error('请输入合法的 JSON 数组'); }
                if (!Array.isArray(members) || !members.length || members.some(item => typeof item !== 'string' && (typeof item !== 'number' || !Number.isFinite(item)))) throw new Error('集合必须包含非空字符串或有限数字成员');
                if (members.some(item => typeof item === 'string' && !item.trim()) || new Set(members.map(String)).size !== members.length) throw new Error('集合成员不得为空或重复');
              } }]}><Input.TextArea rows={3} /></Form.Item>
            </>
          )}
          {editing?.kind === 'parameters' && (
            <>
              <Form.Item name="dimensionText" label="维度"><Input placeholder="time, unit" /></Form.Item>
              <Form.Item name="unit" label="单位"><Input /></Form.Item>
              <Form.Item name="sourceType" label="来源"><Select options={sourceOptions} /></Form.Item>
              <Form.Item name="required" label="运行必填" valuePropName="checked"><Switch /></Form.Item>
              <Form.Item name="defaultText" label="默认值"><Input /></Form.Item>
              <Form.Item name="exampleText" label="示例值"><Input /></Form.Item>
            </>
          )}
          {editing?.kind === 'variables' && (
            <>
              <Form.Item name="variableType" label="类型"><Select options={variableTypeOptions} /></Form.Item>
              <Form.Item name="dimensionText" label="维度/索引"><Input placeholder="unit, time" /></Form.Item>
              <Form.Item name="lowerBound" label="下界"><Input /></Form.Item>
              <Form.Item name="upperBound" label="上界"><Input /></Form.Item>
              <Form.Item name="unit" label="单位"><Input /></Form.Item>
            </>
          )}
          <Form.Item name="description" label="说明"><Input.TextArea rows={3} /></Form.Item>
        </Form>
      </Drawer>
    </>
  );
}
