import { Table as AntTable, type TableProps } from 'antd';
import { useRef, useState, type HTMLAttributes, type PointerEvent } from 'react';

const MIN_WIDTH = 64;
type Widths = Record<string, number>;
type HeaderProps = HTMLAttributes<HTMLTableCellElement> & {
  resizeKey?: string;
  resizeLabel?: string;
  resizeHeaderLabel?: string;
  resizeWidth?: number;
  registerHeader?: (key: string, cell: HTMLTableCellElement | null) => void;
  measureWidths?: () => Widths;
  changeWidths?: (widths: Widths) => void;
};

function ResizableHeaderCell({ resizeKey, resizeLabel, resizeHeaderLabel, resizeWidth, registerHeader, measureWidths, changeWidths, children, ...props }: HeaderProps) {
  const drag = useRef<{ pointerId: number; x: number; widths: Widths } | null>(null);
  const stopDrag = (event: PointerEvent<HTMLSpanElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
  };
  return <th {...props} aria-label={props['aria-label'] ?? resizeHeaderLabel} ref={cell => { if (resizeKey) registerHeader?.(resizeKey, cell); }}>
    {children}
    {resizeKey && <span
      className="table-column-resizer"
      role="separator"
      aria-label={`调整${resizeLabel}列宽`}
      aria-orientation="vertical"
      aria-valuemin={MIN_WIDTH}
      aria-valuenow={resizeWidth}
      tabIndex={0}
      title="拖动调整列宽，方向键微调"
      onClick={event => event.stopPropagation()}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        const widths = measureWidths!();
        drag.current = { pointerId: event.pointerId, x: event.clientX, widths };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const active = drag.current;
        if (!active || active.pointerId !== event.pointerId) return;
        changeWidths!({ ...active.widths, [resizeKey]: Math.max(MIN_WIDTH, Math.round(active.widths[resizeKey] + event.clientX - active.x)) });
      }}
      onPointerUp={stopDrag}
      onPointerCancel={stopDrag}
      onLostPointerCapture={() => { drag.current = null; }}
      onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        const widths = measureWidths!();
        const delta = (event.shiftKey ? 64 : 16) * (event.key === 'ArrowLeft' ? -1 : 1);
        changeWidths!({ ...widths, [resizeKey]: event.key === 'Home' ? MIN_WIDTH : Math.max(MIN_WIDTH, widths[resizeKey] + delta) });
      }}
    />}
  </th>;
}

/** Shared table: keep the original layout until the user adjusts a column. */
export function ResizableTable<T extends object>(props: TableProps<T>) {
  const headers = useRef(new Map<string, HTMLTableCellElement>());
  const [resized, setResized] = useState<{ signature: string; widths: Widths }>();
  const leaves: string[] = [];
  type Columns = NonNullable<TableProps<T>['columns']>;
  const identify = (columns: Columns, parent = ''): void => {
    columns.forEach((column, index) => {
      const key = `${parent}${index}:${String(column.key ?? ('dataIndex' in column ? column.dataIndex : '') ?? '')}`;
      if ('children' in column) identify(column.children, `${key}/`);
      else leaves.push(key);
    });
  };
  identify(props.columns || []);
  const signature = leaves.join('|');
  const widths = resized?.signature === signature ? resized.widths : undefined;
  const measureWidths = () => Object.fromEntries(leaves.map(key => [key, Math.max(MIN_WIDTH, Math.round(headers.current.get(key)?.getBoundingClientRect().width || widths?.[key] || 120))]));
  const changeWidths = (next: Widths) => setResized({ signature, widths: next });
  const mapColumns = (columns: Columns, parent = ''): Columns => columns.map((column, index) => {
    const key = `${parent}${index}:${String(column.key ?? ('dataIndex' in column ? column.dataIndex : '') ?? '')}`;
    if ('children' in column) return { ...column, children: mapColumns(column.children, `${key}/`) };
    return {
      ...column,
      width: widths?.[key] ?? column.width,
      onHeaderCell: current => ({
        ...column.onHeaderCell?.(current),
        resizeKey: key,
        resizeLabel: typeof column.title === 'string' || typeof column.title === 'number' ? String(column.title) : `第 ${leaves.indexOf(key) + 1} `,
        resizeHeaderLabel: typeof column.title === 'string' || typeof column.title === 'number' ? String(column.title) : undefined,
        resizeWidth: widths?.[key] ?? (typeof column.width === 'number' ? column.width : undefined),
        registerHeader: (id: string, cell: HTMLTableCellElement | null) => { if (cell) headers.current.set(id, cell); else headers.current.delete(id); },
        measureWidths,
        changeWidths,
      } as HeaderProps),
    };
  });
  return <AntTable<T>
    {...props}
    className={['resizable-table', props.className].filter(Boolean).join(' ')}
    columns={mapColumns(props.columns || [])}
    components={{ ...props.components, header: { ...props.components?.header, cell: ResizableHeaderCell } }}
    tableLayout={widths ? 'fixed' : props.tableLayout}
    scroll={{ ...props.scroll, x: widths ? Object.values(widths).reduce((sum, width) => sum + width, 0) : props.scroll?.x ?? true }}
  />;
}
