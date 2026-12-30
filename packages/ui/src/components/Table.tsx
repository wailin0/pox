import { clsx } from 'clsx';
import type { KeyboardEvent, ReactNode } from 'react';
import { Skeleton } from './Skeleton.js';

export type TableAlign = 'left' | 'right' | 'center';

export interface TableColumn<T> {
  key: string;
  header: ReactNode;
  align?: TableAlign | undefined;
  numeric?: boolean | undefined;
  width?: string | undefined;
  render: (row: T, index: number) => ReactNode;
}

export interface TableProps<T> {
  columns: readonly TableColumn<T>[];
  rows: readonly T[];
  getRowKey: (row: T, index: number) => string;
  onRowClick?: ((row: T) => void) | undefined;
  emptyState?: ReactNode | undefined;
  caption?: string | undefined;
  stickyHeader?: boolean | undefined;
  loading?: boolean | undefined;
  skeletonRows?: number | undefined;
  className?: string | undefined;
}

function cellAlignClass<T>(column: TableColumn<T>): string | undefined {
  const align = column.align ?? (column.numeric ? 'right' : 'left');
  if (align === 'right') return 'pos-table-cell--right';
  if (align === 'center') return 'pos-table-cell--center';
  return undefined;
}

export function Table<T>({
  columns,
  rows,
  getRowKey,
  onRowClick,
  emptyState,
  caption,
  stickyHeader = true,
  loading = false,
  skeletonRows = 4,
  className,
}: TableProps<T>) {
  if (!loading && rows.length === 0 && emptyState) {
    return <div className={clsx('pos-table-wrap', className)}>{emptyState}</div>;
  }

  const handleRowKeyDown = (event: KeyboardEvent<HTMLTableRowElement>, row: T) => {
    if (!onRowClick) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onRowClick(row);
    }
  };

  return (
    <div className={clsx('pos-table-wrap', className)}>
      <table className={clsx('pos-table', stickyHeader && 'pos-table--sticky')}>
        {caption ? <caption className="pos-table-caption">{caption}</caption> : null}
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                style={column.width ? { width: column.width } : undefined}
                className={clsx(cellAlignClass(column), column.numeric && 'tabular-nums')}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading
            ? Array.from({ length: skeletonRows }, (_, rowIndex) => (
                <tr key={`skeleton-${rowIndex}`}>
                  {columns.map((column) => (
                    <td key={column.key}>
                      <Skeleton variant="text" />
                    </td>
                  ))}
                </tr>
              ))
            : rows.map((row, rowIndex) => (
                <tr
                  key={getRowKey(row, rowIndex)}
                  tabIndex={onRowClick ? 0 : undefined}
                  className={clsx(onRowClick && 'pos-table-row--clickable')}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  onKeyDown={onRowClick ? (event) => handleRowKeyDown(event, row) : undefined}
                >
                  {columns.map((column) => (
                    <td
                      key={column.key}
                      className={clsx(cellAlignClass(column), column.numeric && 'tabular-nums')}
                    >
                      {column.render(row, rowIndex)}
                    </td>
                  ))}
                </tr>
              ))}
        </tbody>
      </table>
    </div>
  );
}
