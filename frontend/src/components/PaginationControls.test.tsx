import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import PaginationControls from './PaginationControls'

afterEach(cleanup)

describe('pagination controls', () => {
  it('shows record and page totals and disables navigation at both boundaries', () => {
    const onPageChange = vi.fn()
    const { rerender } = render(<PaginationControls label="Projects" page={1} pageSize={20} total={41} onPageChange={onPageChange} onPageSizeChange={vi.fn()} />)
    expect(screen.getByText('Showing 1–20 of 41')).toBeInTheDocument()
    expect(screen.getByText('Page 1 of 3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(onPageChange).toHaveBeenCalledWith(2)

    rerender(<PaginationControls label="Projects" page={3} pageSize={20} total={41} onPageChange={onPageChange} onPageSizeChange={vi.fn()} />)
    expect(screen.getByText('Showing 41–41 of 41')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
  })

  it('resets to the first page when the page size changes and hides controls for empty results', () => {
    const onPageSizeChange = vi.fn()
    const { rerender } = render(<PaginationControls label="Tasks" page={2} pageSize={20} total={25} onPageChange={vi.fn()} onPageSizeChange={onPageSizeChange} />)
    fireEvent.change(screen.getByLabelText('Tasks page size'), { target: { value: '10' } })
    expect(onPageSizeChange).toHaveBeenCalledWith(10)
    rerender(<PaginationControls label="Tasks" page={1} pageSize={20} total={0} onPageChange={vi.fn()} onPageSizeChange={onPageSizeChange} />)
    expect(screen.queryByRole('navigation', { name: 'Tasks pages' })).not.toBeInTheDocument()
  })
})
