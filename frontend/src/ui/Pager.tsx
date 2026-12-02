// Previous / next page buttons for server-paginated lists.
import { Button } from './Button';
import { Icon } from './Icon';

interface Props {
  page: number;
  totalPages: number;
  totalItems: number;
  onPage: (page: number) => void;
}

export function Pager({ page, totalPages, totalItems, onPage }: Props) {
  return (
    <nav className="pager" aria-label="Pagination">
      <span>
        {totalItems} {totalItems === 1 ? 'result' : 'results'} · page {page} of {Math.max(totalPages, 1)}
      </span>
      <div className="actions">
        <Button size="sm" onClick={() => onPage(page - 1)} disabled={page <= 1}>
          <Icon name="chevronLeft" size={16} /> Previous
        </Button>
        <Button size="sm" onClick={() => onPage(page + 1)} disabled={page >= totalPages}>
          Next <Icon name="chevronRight" size={16} />
        </Button>
      </div>
    </nav>
  );
}
