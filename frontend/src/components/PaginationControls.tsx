interface PaginationControlsProps {
  label: string
  page: number
  pageSize: number
  total: number
  loading?: boolean
  onPageChange: (page: number) => void
  onPageSizeChange: (pageSize: number) => void
}

export default function PaginationControls({
  label,
  page,
  pageSize,
  total,
  loading = false,
  onPageChange,
  onPageSizeChange,
}: PaginationControlsProps) {
  if (total === 0) return null
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const currentPage = Math.min(Math.max(page, 1), totalPages)
  const firstItem = ((currentPage - 1) * pageSize) + 1
  const lastItem = Math.min(currentPage * pageSize, total)

  return (
    <nav aria-label={`${label} pages`} className="pagination-controls">
      <span className="pagination-controls-range">Showing {firstItem}–{lastItem} of {total}</span>
      <label className="pagination-controls-size"><span>Per page</span>
        <select aria-label={`${label} page size`} disabled={loading} onChange={(event) => onPageSizeChange(Number(event.target.value))} value={pageSize}>
          {[10, 20, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}
        </select>
      </label>
      <div className="pagination-controls-actions">
        <button className="secondary-button" disabled={loading || currentPage <= 1} onClick={() => onPageChange(currentPage - 1)} type="button">Previous</button>
        <span className="pagination-controls-current">Page {currentPage} of {totalPages}</span>
        <button className="secondary-button" disabled={loading || currentPage >= totalPages} onClick={() => onPageChange(currentPage + 1)} type="button">Next</button>
      </div>
    </nav>
  )
}
