import { InputNumber, Space, Typography } from 'antd';
import { useId } from 'react';

export const DEFAULT_MIQP_GAP = 0.001;

export function MiqpGapInput({ value, onChange, disabled }: {
  value: number | null;
  onChange: (value: number | null) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return <Space orientation="vertical" size={4}>
    <Space wrap>
      <label htmlFor={id}>目标相对间隙（mip_gap）</label>
      <InputNumber<number>
        id={id}
        aria-describedby={`${id}-hint`}
        min={0}
        step={DEFAULT_MIQP_GAP}
        placeholder={String(DEFAULT_MIQP_GAP)}
        value={value}
        onChange={onChange}
        disabled={disabled}
      />
    </Space>
    <Typography.Text id={`${id}-hint`} type="secondary">留空使用默认值 0.001（0.1%）。填 0 时，SCIP 会继续尝试证明最优。</Typography.Text>
  </Space>;
}
