import { fireEvent, render, screen } from '@testing-library/react';
import { ResizableTable } from '../../components/ResizableTable';

const columns = [{ title: '名称', dataIndex: 'name' }, { title: '数量', dataIndex: 'count' }];
const rows = [{ key: 'first', name: '模型 A', count: 3 }];
const colWidths = () => [...document.querySelectorAll<HTMLTableColElement>('colgroup col')].map(column => column.style.width);

beforeEach(() => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const configured = this.tagName === 'TH' ? this.closest('table')?.querySelectorAll('colgroup col')[(this as HTMLTableCellElement).cellIndex]?.getAttribute('style')?.match(/width:\s*([\d.]+)px/)?.[1] : undefined;
    const width = configured ? Number(configured) : this.tagName === 'TH' && this.textContent?.includes('名称') ? 200 : 120;
    return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: 40, width, height: 40, toJSON() {} };
  });
});
afterEach(() => vi.restoreAllMocks());

test('keyboard resizing freezes other column widths and keeps all data', () => {
  render(<ResizableTable columns={columns} dataSource={rows} pagination={false} />);
  const handle = screen.getByRole('separator', { name: '调整名称列宽' });
  fireEvent.keyDown(handle, { key: 'ArrowRight' });
  expect(colWidths()).toEqual(['216px', '120px']);
  expect(screen.getByText('模型 A')).toBeInTheDocument();
  expect(handle).toHaveAttribute('aria-valuenow', '216');
});

test('columns respect the minimum width and reset when the column schema changes', () => {
  const { rerender } = render(<ResizableTable columns={columns} dataSource={rows} pagination={false} />);
  const handle = screen.getByRole('separator', { name: '调整名称列宽' });
  fireEvent.keyDown(handle, { key: 'Home' });
  expect(colWidths()[0]).toBe('64px');
  fireEvent.keyDown(handle, { key: 'ArrowLeft' });
  expect(colWidths()[0]).toBe('64px');
  rerender(<ResizableTable columns={[{ title: '金额', dataIndex: 'amount', width: 180 }]} dataSource={[]} pagination={false} />);
  expect(colWidths()).toEqual(['180px']);
  expect(screen.queryByRole('separator', { name: '调整名称列宽' })).not.toBeInTheDocument();
});

test('the resize handle does not trigger sorting while header sorting remains usable', () => {
  const onChange = vi.fn();
  render(<ResizableTable columns={[{ ...columns[0], sorter: true }]} dataSource={rows} onChange={onChange} pagination={false} />);
  fireEvent.click(screen.getByRole('separator', { name: '调整名称列宽' }));
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('columnheader'));
  expect(onChange).toHaveBeenCalled();
});
